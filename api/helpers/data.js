'use strict';

// Local copy of the Open Data Zurich parquet files, queried with DuckDB.
//
// The upstream files are a single row group with unsorted rows and some numeric
// columns stored as text (missing values are empty strings). After each download
// the file is rewritten: numeric columns are cast, rows are sorted by timestamp
// and split into row groups, so DuckDB can skip most of the file for date filters.
//
// The air quality data (#7) is a single file in long format (one row per
// station, pollutant and hour). It is pivoted to one row per station and hour
// with a value and a status column per pollutant, see normalizeAirquality().

const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { DuckDBInstance } = require('@duckdb/node-api');

const SOURCES = {
    mythenquai: 'https://data.stadt-zuerich.ch/dataset/sid_wapo_wetterstationen/download/messwerte_mythenquai_seit2007-heute.parquet',
    tiefenbrunnen: 'https://data.stadt-zuerich.ch/dataset/sid_wapo_wetterstationen/download/messwerte_tiefenbrunnen_seit2007-heute.parquet'
};

const VALUE_COLUMNS = {
    air_temperature: 'DOUBLE',
    water_temperature: 'DOUBLE',
    wind_gust_max_10min: 'DOUBLE',
    wind_speed_avg_10min: 'DOUBLE',
    wind_force_avg_10min: 'INTEGER', // recalculated from wind_speed_avg_10min, see beaufortSql()
    wind_direction: 'INTEGER',
    windchill: 'DOUBLE',
    barometric_pressure_qfe: 'DOUBLE',
    precipitation: 'DOUBLE',
    dew_point: 'DOUBLE',
    global_radiation: 'DOUBLE',
    humidity: 'DOUBLE',
    water_level: 'DOUBLE'
};

const AIRQUALITY_SOURCE = 'https://data.stadt-zuerich.ch/dataset/ugz_luftschadstoffmessung_stundenwerte/download/ugz_ogd_air_h1.parquet';

// upstream `Standort` -> slug and title of the station
const AIRQUALITY_STATIONS = {
    stampfenbachstrasse: { id: 'Zch_Stampfenbachstrasse', title: 'Stampfenbachstrasse' },
    schimmelstrasse: { id: 'Zch_Schimmelstrasse', title: 'Schimmelstrasse' },
    rosengartenstrasse: { id: 'Zch_Rosengartenstrasse', title: 'Rosengartenstrasse' },
    heubeeribueel: { id: 'Zch_Heubeeribüel', title: 'Heubeeribüel' }
};

// column name -> upstream `Parameter`
const POLLUTANTS = {
    co: 'CO',
    no: 'NO',
    no2: 'NO2',
    nox: 'NOx',
    o3: 'O3',
    pm10: 'PM10',
    pm25: 'PM2.5',
    so2: 'SO2'
};

// upstream `Status` -> status of the API
const AIRQUALITY_STATUS = {
    bereinigt: 'validated',
    provisorisch: 'provisional'
};

const ROW_GROUP_SIZE = 50000;

// Upper bounds (exclusive, in m/s, at 0.1 m/s resolution) of the Beaufort
// scale 0..11 according to the WMO definition, everything above is 12.
const BEAUFORT_LIMITS = [0.3, 1.6, 3.4, 5.5, 8.0, 10.8, 13.9, 17.2, 20.8, 24.5, 28.5, 32.7];

// SQL expression that converts a wind speed in m/s to the Beaufort scale.
// The upstream column wind_force_avg_10min mostly contains the wind speed in
// m/s instead of Beaufort (#45), therefore it is ignored and recalculated.
function beaufortSql(speedColumn) {
    const cases = BEAUFORT_LIMITS
        .map((limit, force) => `WHEN ${speedColumn} < ${limit} THEN ${force}`)
        .join(' ');
    return `CAST(CASE WHEN ${speedColumn} IS NULL THEN NULL ${cases} ELSE ${BEAUFORT_LIMITS.length} END AS INTEGER)`;
}

let instancePromise = null;
let readyPromise = Promise.resolve();
const running = new Set();
const timers = [];

function dataDir() {
    return process.env.DATA_DIR || path.join(__dirname, '..', '..', 'data');
}

function stationFile(station) {
    return path.join(dataDir(), `${station}.parquet`);
}

function sqlString(value) {
    return `'${String(value).replace(/'/g, "''")}'`;
}

function airqualityFile() {
    return path.join(dataDir(), 'airquality.parquet');
}

// SQL table expression for a station, e.g. `read_parquet('/data/mythenquai.parquet')`
function source(station) {
    if (!(station in SOURCES)) {
        throw new Error(`Unknown station: ${station}`);
    }
    return `read_parquet(${sqlString(stationFile(station))})`;
}

// SQL table expression for the air quality data of a station (with a `station` column),
// or of all stations if no station is given
function airqualitySource(station) {
    const table = `read_parquet(${sqlString(airqualityFile())})`;
    if (!station) {
        return table;
    }
    if (!(station in AIRQUALITY_STATIONS)) {
        throw new Error(`Unknown station: ${station}`);
    }
    return `(SELECT * FROM ${table} WHERE station = ${sqlString(station)})`;
}

// `weather` or `airquality` for a known station, otherwise undefined
function stationType(station) {
    if (Object.prototype.hasOwnProperty.call(SOURCES, station)) {
        return 'weather';
    }
    if (Object.prototype.hasOwnProperty.call(AIRQUALITY_STATIONS, station)) {
        return 'airquality';
    }
    return undefined;
}

function instance() {
    if (!instancePromise) {
        instancePromise = DuckDBInstance.create(':memory:', {
            memory_limit: process.env.DUCKDB_MEMORY_LIMIT || '256MB',
            // spill to the data directory (the default `.tmp` in the working
            // directory is not writable in the docker image)
            temp_directory: path.join(dataDir(), '.duckdb_tmp'),
            threads: String(process.env.DUCKDB_THREADS || 2)
        });
    }
    return instancePromise;
}

async function withConnection(fn) {
    const db = await instance();
    const connection = await db.connect();
    try {
        return await fn(connection);
    } finally {
        connection.closeSync();
    }
}

// Run a query and return the rows as plain JS objects
// (timestamps as Date, BIGINT as BigInt, NULL as null).
async function query(sql, params) {
    return withConnection(async (connection) => {
        const reader = await connection.runAndReadAll(sql, params);
        return reader.getRowObjectsJS();
    });
}

// Rewrite a raw upstream parquet file into the optimized layout.
async function normalize(inputFile, outputFile) {
    const casts = Object.entries(VALUE_COLUMNS)
        .map(([col, type]) => `TRY_CAST(NULLIF(TRIM(CAST(${col} AS VARCHAR)), '') AS ${type}) AS ${col}`)
        .join(',\n            ');
    const sql = `
        COPY (
            SELECT * REPLACE (${beaufortSql('wind_speed_avg_10min')} AS wind_force_avg_10min)
            FROM (
                SELECT
                    CAST(timestamp_utc AS TIMESTAMPTZ) AS timestamp_utc,
                    CAST(timestamp_cet AS TIMESTAMPTZ) AS timestamp_cet,
                    ${casts}
                FROM read_parquet(${sqlString(inputFile)})
            )
            ORDER BY timestamp_cet
        ) TO ${sqlString(outputFile)} (FORMAT parquet, COMPRESSION zstd, ROW_GROUP_SIZE ${ROW_GROUP_SIZE})`;
    await withConnection((connection) => connection.run(sql));

    const [stats] = await query(
        `SELECT COUNT(*) AS row_count, MAX(timestamp_utc) AS latest FROM read_parquet(${sqlString(outputFile)})`
    );
    return { rowCount: Number(stats.row_count), latest: stats.latest };
}

// Rewrite the raw upstream air quality file (long format) into one row per
// station and hour. `Datum` is the start of the hourly interval (UTC+1, stored
// as TIMESTAMPTZ), stations that are not in AIRQUALITY_STATIONS are dropped.
async function normalizeAirquality(inputFile, outputFile) {
    const stationCase = Object.entries(AIRQUALITY_STATIONS)
        .map(([slug, s]) => `WHEN ${sqlString(s.id)} THEN ${sqlString(slug)}`)
        .join(' ');
    const statusCase = Object.entries(AIRQUALITY_STATUS)
        .map(([from, to]) => `WHEN ${sqlString(from)} THEN ${sqlString(to)}`)
        .join(' ');
    const columns = Object.entries(POLLUTANTS)
        .map(([col, param]) => {
            const filter = `FILTER (WHERE parameter = ${sqlString(param)})`;
            return `MAX(value) ${filter} AS ${col},\n                MAX(status) ${filter} AS ${col}_status`;
        })
        .join(',\n                ');
    const sql = `
        COPY (
            SELECT
                station,
                timestamp AS timestamp_utc,
                timestamp AS timestamp_cet,
                ${columns}
            FROM (
                SELECT
                    CAST(Datum AS TIMESTAMPTZ) AS timestamp,
                    CASE Standort ${stationCase} END AS station,
                    Parameter AS parameter,
                    CAST(Wert AS DOUBLE) AS value,
                    CASE Status ${statusCase} ELSE Status END AS status
                FROM read_parquet(${sqlString(inputFile)})
            )
            WHERE station IS NOT NULL
            GROUP BY timestamp, station
            ORDER BY timestamp, station
        ) TO ${sqlString(outputFile)} (FORMAT parquet, COMPRESSION zstd, ROW_GROUP_SIZE ${ROW_GROUP_SIZE})`;
    await withConnection((connection) => connection.run(sql));

    const [stats] = await query(
        `SELECT COUNT(*) AS row_count, MAX(timestamp_utc) AS latest FROM read_parquet(${sqlString(outputFile)})`
    );
    return { rowCount: Number(stats.row_count), latest: stats.latest };
}

async function download(url, file) {
    const res = await fetch(url, { redirect: 'follow' });
    if (!res.ok) {
        throw new Error(`Download of ${url} failed: HTTP ${res.status}`);
    }
    await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(file));
}

// Download `url`, rewrite it with `normalizeFn` and replace `target`.
// Errors are logged; an existing file is kept when the refresh fails.
async function refreshFile(name, url, target, normalizeFn) {
    const raw = `${target}.download`;
    const tmp = `${target}.tmp`;
    try {
        await download(url, raw);
        const stats = await normalizeFn(raw, tmp);
        if (stats.rowCount === 0) {
            throw new Error('downloaded file contains no rows');
        }
        // atomic swap: running queries keep reading the old file
        await fs.promises.rename(tmp, target);
        console.log(`[data] ${name}: ${stats.rowCount} rows, latest ${stats.latest && stats.latest.toISOString()}`);
    } catch (err) {
        console.error(`[data] refresh of ${name} failed:`, err);
    } finally {
        await fs.promises.rm(raw, { force: true });
        await fs.promises.rm(tmp, { force: true });
    }
}

// Runs `fn` unless it is still running from the last interval
async function once(key, fn) {
    if (running.has(key)) {
        return;
    }
    running.add(key);
    try {
        await fs.promises.mkdir(dataDir(), { recursive: true });
        await fn();
    } finally {
        running.delete(key);
    }
}

// Download and rewrite the files of all weather stations
function refresh() {
    return once('weather', async () => {
        for (const station of Object.keys(SOURCES)) {
            await refreshFile(station, SOURCES[station], stationFile(station), normalize);
        }
    });
}

// Download and rewrite the air quality file
function refreshAirquality() {
    return once('airquality', () => refreshFile('airquality', AIRQUALITY_SOURCE, airqualityFile(), normalizeAirquality));
}

function schedule(fn, minutes) {
    if (minutes > 0) {
        const timer = setInterval(fn, minutes * 60 * 1000);
        timer.unref();
        timers.push(timer);
    }
}

// Load the data now and then periodically: the weather data every
// REFRESH_INTERVAL_MINUTES (default: 10), the air quality data every
// AIRQUALITY_REFRESH_INTERVAL_MINUTES (default: 60, it is updated hourly).
function start() {
    readyPromise = Promise.all([refresh(), refreshAirquality()]);
    if (timers.length === 0) {
        schedule(refresh, parseFloat(process.env.REFRESH_INTERVAL_MINUTES || '10'));
        schedule(refreshAirquality, parseFloat(process.env.AIRQUALITY_REFRESH_INTERVAL_MINUTES || '60'));
    }
    return readyPromise;
}

// Resolves once the first refresh after start() has finished.
function ready() {
    return readyPromise;
}

module.exports = {
    SOURCES,
    VALUE_COLUMNS,
    AIRQUALITY_SOURCE,
    AIRQUALITY_STATIONS,
    POLLUTANTS,
    source,
    airqualitySource,
    stationType,
    sqlString,
    stationFile,
    airqualityFile,
    query,
    normalize,
    normalizeAirquality,
    refresh,
    refreshAirquality,
    start,
    ready
};
