'use strict';

// Local copy of the Open Data Zurich parquet files, queried with DuckDB.
//
// The upstream files are a single row group with unsorted rows and some numeric
// columns stored as text (missing values are empty strings). After each download
// the file is rewritten: numeric columns are cast, rows are sorted by timestamp
// and split into row groups, so DuckDB can skip most of the file for date filters.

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
let refreshRunning = false;
let timer = null;

function dataDir() {
    return process.env.DATA_DIR || path.join(__dirname, '..', '..', 'data');
}

function stationFile(station) {
    return path.join(dataDir(), `${station}.parquet`);
}

function sqlString(value) {
    return `'${String(value).replace(/'/g, "''")}'`;
}

// SQL table expression for a station, e.g. `read_parquet('/data/mythenquai.parquet')`
function source(station) {
    if (!(station in SOURCES)) {
        throw new Error(`Unknown station: ${station}`);
    }
    return `read_parquet(${sqlString(stationFile(station))})`;
}

function instance() {
    if (!instancePromise) {
        instancePromise = DuckDBInstance.create(':memory:', {
            memory_limit: process.env.DUCKDB_MEMORY_LIMIT || '256MB',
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

async function download(url, file) {
    const res = await fetch(url, { redirect: 'follow' });
    if (!res.ok) {
        throw new Error(`Download of ${url} failed: HTTP ${res.status}`);
    }
    await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(file));
}

async function refreshStation(station) {
    const target = stationFile(station);
    const raw = `${target}.download`;
    const tmp = `${target}.tmp`;
    try {
        await download(SOURCES[station], raw);
        const stats = await normalize(raw, tmp);
        if (stats.rowCount === 0) {
            throw new Error('downloaded file contains no rows');
        }
        // atomic swap: running queries keep reading the old file
        await fs.promises.rename(tmp, target);
        console.log(`[data] ${station}: ${stats.rowCount} rows, latest ${stats.latest && stats.latest.toISOString()}`);
    } finally {
        await fs.promises.rm(raw, { force: true });
        await fs.promises.rm(tmp, { force: true });
    }
}

// Download and rewrite the files of all stations. Errors are logged; an
// existing file is kept when its refresh fails.
async function refresh() {
    if (refreshRunning) {
        return;
    }
    refreshRunning = true;
    try {
        await fs.promises.mkdir(dataDir(), { recursive: true });
        for (const station of Object.keys(SOURCES)) {
            try {
                await refreshStation(station);
            } catch (err) {
                console.error(`[data] refresh of ${station} failed:`, err);
            }
        }
    } finally {
        refreshRunning = false;
    }
}

// Load the data now and then every REFRESH_INTERVAL_MINUTES (default: 10).
function start() {
    const minutes = parseFloat(process.env.REFRESH_INTERVAL_MINUTES || '10');
    readyPromise = refresh();
    if (minutes > 0 && !timer) {
        timer = setInterval(refresh, minutes * 60 * 1000);
        timer.unref();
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
    source,
    sqlString,
    stationFile,
    query,
    normalize,
    refresh,
    start,
    ready
};
