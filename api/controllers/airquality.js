const _ = require('lodash');
const data = require('../helpers/data');
const measurementsHelper = require('../helpers/measurements');

exports.buildQuery = buildQuery;
exports.toValues = toValues;
exports.airquality = measurementsHelper.handler(buildQuery, toValues, false, 'airquality');
exports.allAirquality = exports.airquality; // GET /airquality (all stations)

// units of the pollutants (as in the upstream column `Einheit`)
var UNITS = {
    co: 'mg/m³',
    no: 'µg/m³',
    no2: 'µg/m³',
    nox: 'ppb',
    o3: 'µg/m³',
    pm10: 'µg/m³',
    pm25: 'µg/m³',
    so2: 'µg/m³'
};

// the status of a pollutant is stored in the column `<pollutant>_status`
// (`validated` or `provisional`, null if there is no measurement)
function toValues(row) {
    var values = {
        timestamp_cet: {
            value: measurementsHelper.timestampCet.parseFn(row.timestamp_cet),
            unit: '',
            status: 'ok'
        }
    };
    Object.keys(data.POLLUTANTS).forEach(function(pollutant) {
        var value = row[pollutant];
        values[pollutant] = {
            value: (value === null || typeof value === 'undefined') ? null : value,
            unit: UNITS[pollutant],
            status: _.isNil(row[`${pollutant}_status`]) ? null : row[`${pollutant}_status`]
        };
    });
    return values;
}

// `station` and `sort` are validated by the swagger definition (enum and pattern),
// if `station` is empty, the measurements of all stations are queried
function buildQuery(station, startDate, endDate, sort, limit, offset) {
    return measurementsHelper.buildQuery(data.airqualitySource(station), !station, startDate, endDate, sort, limit, offset);
}

exports.UNITS = UNITS;
