const _ = require('lodash');
const data = require('../helpers/data');
const measurementsHelper = require('../helpers/measurements');
const { parseNumber } = measurementsHelper;

// Weather measurements of the stations Tiefenbrunnen and Mythenquai,
// also returned by /measurements (see measurement.js)

exports.buildQuery = buildQuery;
exports.toValues = toValues;
exports.stationTable = stationTable;
exports.weather = measurementsHelper.handler(buildQuery, toValues, false, 'weather');
exports.allWeather = exports.weather; // GET /weather (all stations)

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

// the columns of the weather data (in the order of the parquet file), a row
// of /measurements?type=all contains the air quality columns as well
var VALUE_KEYS = ['timestamp_cet'].concat(Object.keys(data.VALUE_COLUMNS));

function toValues(row) {
    return _.mapValues(_.pick(row, VALUE_KEYS), function(element, attr) {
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

function configFor(title, keyMapping) {
    if (title in keyMapping) {
        return keyMapping[title];
    }
    return {
        unit: '',
        parseFn: _.identity
    };
}
