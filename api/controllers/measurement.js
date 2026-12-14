const _ = require('lodash');
const data = require('../helpers/data');
const measurementsHelper = require('../helpers/measurements');
const { parseNumber } = measurementsHelper;

exports.buildQuery = buildQuery;
exports.measurements = measurementsHelper.handler(buildQuery, toValues, true);
exports.allMeasurements = exports.measurements; // GET /measurements (all stations)
exports.stations = stations;

var keyMapping = {
    'timestamp_cet': measurementsHelper.timestampCet,
    'air_temperature': {
        unit: '°C',
        parseFn: parseNumber(parseFloat)
    },
    'water_temperature': {
        unit: '°C',
        parseFn: parseNumber(parseFloat)
    },
    'wind_gust_max_10min': {
        unit: 'm/s',
        parseFn: parseNumber(parseFloat)
    },
    'wind_speed_avg_10min': {
        unit: 'm/s',
        parseFn: parseNumber(parseFloat)
    },
    'wind_force_avg_10min': {
        unit: 'bft',
        parseFn: parseNumber(parseInt)
    },
    'wind_direction': {
        unit: '°',
        parseFn: parseNumber(parseInt)
    },
    'windchill': {
        unit: '°C',
        parseFn: parseNumber(parseFloat)
    },
    'barometric_pressure_qfe': {
        unit: 'hPa',
        parseFn: parseNumber(parseFloat)
    },
    'precipitation': {
        unit: 'mm',
        parseFn: parseNumber(parseFloat)
    },
    'dew_point': {
        unit: '°C',
        parseFn: parseNumber(parseFloat)
    },
    'global_radiation': {
        unit: 'W/m²',
        parseFn: parseNumber(parseFloat)
    },
    'humidity': {
        unit: '%',
        parseFn: parseNumber(parseFloat)
    },
    'water_level': {
        unit: 'm',
        parseFn: parseNumber(parseFloat)
    }
};

function toValues(row) {
    return _.mapValues(_.omit(row, ['station', 'timestamp_utc']), function(element, attr) {
        var config = configFor(attr, keyMapping);
        return {
            'value': config.parseFn(element),
            'unit': config.unit,
            'status': 'ok'
        };
    });
}

// SQL table expression with a `station` column for the given station,
// or for all stations (UNION ALL) if no station is given
function stationTable(station) {
    var stations = station ? [station] : Object.keys(data.SOURCES);
    var selects = stations.map((s) => `SELECT ${data.sqlString(s)} AS station, * FROM ${data.source(s)}`);
    return `(${selects.join(' UNION ALL ')})`;
}

// `station` and `sort` are validated by the swagger definition (enum and pattern),
// if `station` is empty, the measurements of all stations are queried
function buildQuery(station, startDate, endDate, sort, limit, offset) {
    return measurementsHelper.buildQuery(stationTable(station), !station, startDate, endDate, sort, limit, offset);
}

var STATIONS = [
    { slug: 'tiefenbrunnen', title: 'Tiefenbrunnen', type: 'weather' },
    { slug: 'mythenquai', title: 'Mythenquai', type: 'weather' }
].concat(Object.entries(data.AIRQUALITY_STATIONS).map(([slug, s]) => ({
    slug: slug,
    title: s.title,
    type: 'airquality'
})));

function stations(req, res) {
    var type = req.swagger.params.type ? req.swagger.params.type.value : undefined;
    res.json({
        ok: true,
        result: type ? STATIONS.filter((s) => s.type === type) : STATIONS
    });
}

function configFor(title, keyMapping) {
    if (title in keyMapping) {
        return keyMapping[title];
    }
    return {
        unit: '',
        parseFn: _.identity
    };
}
