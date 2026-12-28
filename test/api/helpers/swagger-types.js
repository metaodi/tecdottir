var should = require('should');
var swagger = require('../../../api/helpers/swagger');
var data = require('../../../api/helpers/data');

// The types of the measurement values in the API definition must match the
// types of the columns in the parquet files (see #53).
describe('API definition', function() {
    var measurement = swagger.load().components.schemas.Measurement.properties;
    var expected = { DOUBLE: 'number', BIGINT: 'integer' };

    Object.keys(data.VALUE_COLUMNS).forEach(function(column) {
        it(`declares the value type of ${column} like the data`, function() {
            should.exist(measurement[column], `${column} is missing in the definition`);
            measurement[column].properties.value.type.should.equal(expected[data.VALUE_COLUMNS[column]]);
        });
    });
});

describe('API definition (air quality)', function() {
    var definition = swagger.load();
    var measurement = definition.components.schemas.AirqualityMeasurement.properties;
    var airquality = require('../../../api/controllers/airquality');

    Object.keys(data.POLLUTANTS).forEach(function(pollutant) {
        it(`declares the pollutant ${pollutant}`, function() {
            should.exist(measurement[pollutant], `${pollutant} is missing in the definition`);
            // `allOf` is used to add a description to the reference
            var ref = measurement[pollutant].$ref || measurement[pollutant].allOf[0].$ref;
            ref.should.equal('#/components/schemas/AirqualityValue');
            should.exist(airquality.UNITS[pollutant], `${pollutant} has no unit`);
        });
    });

    it('declares the air quality stations', function() {
        var param = definition.paths['/airquality/{station}{format}'].get.parameters[0];
        param.schema.enum.should.eql(Object.keys(data.AIRQUALITY_STATIONS));
    });
});

describe('API definition (stations)', function() {
    var definition = swagger.load();
    var stationEnum = (path) => definition.paths[path].get.parameters[0].schema.enum;

    it('declares the weather stations', function() {
        stationEnum('/weather/{station}{format}').slice().sort().should.eql(Object.keys(data.SOURCES).sort());
    });

    it('declares all stations for /measurements/{station}', function() {
        stationEnum('/measurements/{station}{format}').slice().sort().should.eql(
            Object.keys(data.SOURCES).concat(Object.keys(data.AIRQUALITY_STATIONS)).sort()
        );
    });

    it('declares a sort pattern for every type on /measurements', function() {
        ['/measurements{format}', '/measurements/{station}{format}'].forEach(function(path) {
            var sort = definition.paths[path].get.parameters.find((p) => p.name === 'sort');
            Object.keys(sort['x-pattern-by-type']).should.eql(['weather', 'airquality']);
        });
    });
});

describe('API definition (format)', function() {
    var definition = swagger.load();

    ['/measurements', '/weather', '/airquality'].forEach(function(path) {
        [path, `${path}/{station}`].forEach(function(p) {
            it(`declares the format of ${p}`, function() {
                should.not.exist(definition.paths[p]);
                var refs = definition.paths[`${p}{format}`].get.parameters.map((param) => param.$ref);
                refs.should.containEql('#/components/parameters/format');
            });
        });
    });

    it('selects JSON by default', function() {
        var format = definition.components.parameters.format;
        format.schema.enum.should.eql(['.json', '.csv']);
        format.schema.default.should.equal('.json');
    });
});

describe('API definition (version)', function() {
    it('uses the version of package.json', function() {
        swagger.load().info.version.should.equal(require('../../../package.json').version);
    });
});
