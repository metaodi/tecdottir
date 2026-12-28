'use strict';

// GET /measurements: weather and air quality measurements.
//
// `/measurements/{station}` returns the measurements of a weather station
// (like `/weather/{station}`) or of an air quality station (like
// `/airquality/{station}`), `/measurements` returns the measurements of the
// stations of the given `type` (default: `weather`, `all` for both).
// For backwards compatibility the result is sorted by `timestamp_cet asc`
// if no `sort` parameter is given.

const data = require('../helpers/data');
const measurementsHelper = require('../helpers/measurements');
const swagger = require('../helpers/swagger');
const weather = require('./weather');
const airquality = require('./airquality');

const TYPES = {
    weather: weather,
    airquality: airquality
};

exports.measurements = measurements;
exports.allMeasurements = allMeasurements;
exports.buildQuery = buildQuery;
exports.stations = stations;

// GET /measurements/{station}
function measurements(req, res) {
    var type = data.stationType(req.swagger.params.station.value);
    respond(req, res, type, TYPES[type].buildQuery, TYPES[type].toValues);
}

// GET /measurements
function allMeasurements(req, res) {
    var type = req.swagger.params.type.value;
    if (type === 'all') {
        return respond(req, res, type, buildQuery, toValues);
    }
    respond(req, res, type, TYPES[type].buildQuery, TYPES[type].toValues);
}

// The definition allows the sort columns of both types (the pattern can't
// depend on the station), the columns of the requested type are checked here
// (`x-pattern-by-type` of the sort parameter).
function respond(req, res, type, buildFn, toValuesFn) {
    var patterns = req.swagger.params.sort.schema['x-pattern-by-type'] || {};
    if (patterns[type]) {
        var errors = swagger.revalidate(req, 'sort', { pattern: patterns[type] });
        if (errors.length > 0) {
            return swagger.sendValidationErrors(res, errors);
        }
    }
    measurementsHelper.handler(buildFn, toValuesFn, true, type)(req, res);
}

// measurements of all stations (weather and air quality), the rows contain
// the columns of both types (the missing ones are NULL)
function buildQuery(station, startDate, endDate, sort, limit, offset) {
    var table = `(SELECT * FROM ${weather.stationTable(null)} UNION ALL BY NAME SELECT * FROM ${data.airqualitySource(null)})`;
    return measurementsHelper.buildQuery(table, true, startDate, endDate, sort, limit, offset);
}

function toValues(row) {
    return TYPES[data.stationType(row.station)].toValues(row);
}

var STATIONS = [
    { slug: 'tiefenbrunnen', title: 'Tiefenbrunnen', type: 'weather' },
    { slug: 'mythenquai', title: 'Mythenquai', type: 'weather' }
].concat(Object.entries(data.AIRQUALITY_STATIONS).map(([slug, s]) => ({
    slug: slug,
    title: s.title,
    type: 'airquality'
})));

// GET /stations
function stations(req, res) {
    var type = req.swagger.params.type ? req.swagger.params.type.value : undefined;
    res.json({
        ok: true,
        result: type ? STATIONS.filter((s) => s.type === type) : STATIONS
    });
}
