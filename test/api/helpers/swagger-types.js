var should = require('should');
var swagger = require('../../../api/helpers/swagger');
var data = require('../../../api/helpers/data');

// The types of the measurement values in the API definition must match the
// types the parquet columns are cast to (see #53).
describe('API definition', function() {
    var measurement = swagger.load().components.schemas.Measurement.properties;
    var expected = { DOUBLE: 'number', INTEGER: 'integer' };

    Object.keys(data.VALUE_COLUMNS).forEach(function(column) {
        it(`declares the value type of ${column} like the data`, function() {
            should.exist(measurement[column], `${column} is missing in the definition`);
            measurement[column].properties.value.type.should.equal(expected[data.VALUE_COLUMNS[column]]);
        });
    });
});
