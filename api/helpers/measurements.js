'use strict';

// Query logic shared by the measurement endpoints (weather and air quality):
// filter by date, sort, paginate and convert the rows to the API format.

const _ = require('lodash');
const Moment = require('moment-timezone');
const data = require('./data');

function parseNumber(parseFn) {
    return (v) => (v === null || typeof v === 'undefined') ? null : parseFn(v);
}

const timestampCet = {
    unit: '',
    parseFn: (v) => (v === null) ? null : Moment(v).tz('Europe/Zurich').format()
};

// `table` is an SQL table expression with a `station` column,
// `multiStation` is true if it contains several stations (then the result is
// additionally sorted by station to get a stable order, needed for pagination).
// `sort` must be validated by the caller (see the patterns in swagger.yaml).
function buildQuery(table, multiStation, startDate, endDate, sort, limit, offset) {
    var query = `SELECT * FROM ${table} WHERE 1 = 1`;
    var countQuery = `SELECT COUNT(1) AS total_count FROM ${table} WHERE 1 = 1`;
    var params = [];
    var countParams = [];

    if (startDate) {
        var startDateObj = Moment(startDate).tz('Europe/Zurich').startOf('day').toISOString();
        const sc = params.push(startDateObj);
        query = `${query} AND timestamp_cet >= $${sc}::TIMESTAMPTZ`;
        const csc = countParams.push(startDateObj);
        countQuery = `${countQuery} AND timestamp_cet >= $${csc}::TIMESTAMPTZ`;
    }
    if (endDate) {
        var endDateObj = Moment(endDate).tz('Europe/Zurich').startOf('day').toISOString();
        const ec = params.push(endDateObj);
        query = `${query} AND timestamp_cet < $${ec}::TIMESTAMPTZ`;
        const cec = countParams.push(endDateObj);
        countQuery = `${countQuery} AND timestamp_cet < $${cec}::TIMESTAMPTZ`;
    }

    // measurements of different stations have the same timestamps,
    // sort by station as well to get a stable order (needed for pagination)
    if (multiStation && !/(^|,)\s*station\b/.test(sort)) {
        sort = `${sort}, station asc`;
    }
    query = `${query} ORDER BY ${sort}`;

    const lc = params.push(limit);
    query = `${query} LIMIT $${lc}`;

    const oc = params.push(offset);
    query = `${query} OFFSET $${oc}`;

    return {
        'query': query,
        'countQuery': countQuery,
        'queryParams': params,
        'countParams': countParams
    };
}

// Runs the query built by `buildFn(station, startDate, endDate, sort, limit, offset)`
// for the swagger parameters and converts each row with `toValues(row)`.
// With `legacySort` the result is sorted by `timestamp_cet asc` if no sort
// parameter is given (instead of the default of the definition).
async function run(params, buildFn, toValues, legacySort) {
    // without a station (e.g. GET /measurements) the measurements of all stations are returned
    var station = params.station ? params.station.value : null;
    var startDate = params.startDate.value;
    var endDate = params.endDate.value;
    var sort = params.sort.value || 'timestamp_cet desc';
    // this is to avoid a BC-break, before introducing the sort value
    // the result was always sorted by `timestamp_cet asc`, but we want to
    // use `timestamp_cet desc` as default value on Swagger UI
    if (legacySort && !params.sort.raw) {
        sort = 'timestamp_cet asc';
    }
    var limit = (typeof params.limit.value !== 'undefined') ? params.limit.value : 500;
    var offset = params.offset.value || 0;

    try {
        const { query, countQuery, queryParams, countParams } = buildFn(station, startDate, endDate, sort, limit, offset);

        await data.ready();
        const rows = await data.query(query, queryParams);
        const countRows = await data.query(countQuery, countParams);
        var container = _.map(rows, function(row) {
            return {
                'station': row['station'],
                'type': data.stationType(row['station']),
                'timestamp': row['timestamp_utc'],
                'values': toValues(row)
            };
        });
        return {
            ok: true,
            total_count: Number(countRows[0]['total_count']),
            row_count: rows.length,
            result: container
        };
    } catch (err) {
        console.error(err.stack);
        return {
            ok: false,
            message: err
        };
    }
}

// One row per parameter keeps the same columns for weather and air quality.
function toCsv(rows) {
    const lines = ['station,type,timestamp,timestamp_cet,parameter,value,unit,status'];
    for (const row of rows) {
        const { timestamp_cet, ...parameters } = row.values;
        for (const [name, reading] of Object.entries(parameters)) {
            lines.push([
                row.station, row.type, row.timestamp.toISOString(), timestamp_cet.value,
                name, reading.value, reading.unit, reading.status
            ].map(csvField).join(','));
        }
    }
    return lines.join('\r\n') + '\r\n';
}

function csvField(value) {
    if (value == null) return '';
    const text = String(value);
    return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}

// express handler for `run`
function handler(buildFn, toValues, legacySort) {
    return function(req, res) {
        run(req.swagger.params, buildFn, toValues, legacySort)
            .then(result => {
                res.vary('Accept');
                if (result.ok && req.accepts(['json', 'csv']) === 'csv') {
                    return res.type('text/csv').send(toCsv(result.result));
                }
                res.json(result);
            });
    };
}

module.exports = {
    parseNumber,
    timestampCet,
    buildQuery,
    run,
    handler
};
