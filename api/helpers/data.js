'use strict';

// Local copy of the Open Data Zurich parquet files, queried with DuckDB.
//
// The weather files are used as they are: they are typed, sorted by timestamp
// and split into row groups, so DuckDB can skip most of the file for date filters.
// After each download the schema is checked (see checkWeather()), a file with an
// unexpected schema is rejected and the previous file is kept.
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

// value columns of the weather files and their type in the upstream files
const VALUE_COLUMNS = {
    air_temperature: 'DOUBLE',
    water_temperature: 'DOUBLE',
    wind_gust_max_10min: 'DOUBLE',
    wind_speed_avg_10min: 'DOUBLE',
    wind_force_avg_10min: 'BIGINT', // Beaufort scale (0-12)
    wind_direction: 'BIGINT',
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

// Check that a downloaded weather file has the expected columns and types.
// Throws an error otherwise, returns the number of rows and the latest timestamp.
async function checkWeather(file) {
    const expected = Object.assign({
        timestamp_utc: 'TIMESTAMP WITH TIME ZONE',
        timestamp_cet: 'TIMESTAMP WITH TIME ZONE'
    }, VALUE_COLUMNS);
    const columns = await query(`DESCRIBE SELECT * FROM read_parquet(${sqlString(file)})`);
    const actual = Object.fromEntries(columns.map((c) => [c.column_name, c.column_type]));
    const errors = Object.entries(expected)
        .filter(([col, type]) => actual[col] !== type)
        .map(([col, type]) => `${col}: expected ${type}, got ${actual[col] || 'no column'}`);
    if (errors.length > 0) {
        throw new Error(`unexpected schema (${errors.join('; ')})`);
    }

    const [stats] = await query(
        `SELECT COUNT(*) AS row_count, MAX(timestamp_utc) AS latest FROM read_parquet(${sqlString(file)})`
    );
    return { rowCount: Number(stats.row_count), latest: stats.latest };
}

// Check a downloaded weather file and move it to `outputFile`
async function prepareWeather(inputFile, outputFile) {
    const stats = await checkWeather(inputFile);
    await fs.promises.rename(inputFile, outputFile);
    return stats;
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

// Download `url`, prepare it with `prepareFn` (check or rewrite) and replace `target`.
// Errors are logged; an existing file is kept when the refresh fails.
async function refreshFile(name, url, target, prepareFn) {
    const raw = `${target}.download`;
    const tmp = `${target}.tmp`;
    try {
        await download(url, raw);
        const stats = await prepareFn(raw, tmp);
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

// Download and check the files of all weather stations
function refresh() {
    return once('weather', async () => {
        for (const station of Object.keys(SOURCES)) {
            await refreshFile(station, SOURCES[station], stationFile(station), prepareWeather);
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
    checkWeather,
    normalizeAirquality,
    refresh,
    refreshAirquality,
    start,
    ready
};
