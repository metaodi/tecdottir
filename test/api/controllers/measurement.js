var should = require('should');
var request = require('supertest');
var fs = require('fs');
var os = require('os');
var path = require('path');
var Sinon = require('sinon');

// use parquet files generated from the JSON fixtures instead of the real data
var dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tecdottir-test-'));
process.env.DATA_DIR = dataDir;

var data = require('../../../api/helpers/data');
var measurement = require('../../../api/controllers/measurement');
var server = require('../../../app');

var fixtures = {
    mythenquai: './test/api/controllers/mythenquai-fixture-2017-03-31.json',
    tiefenbrunnen: './test/api/controllers/tiefenbrunnen-fixture-2022-03-31.json'
};

// JSON fixture -> raw parquet (like the upstream file) -> normalized parquet
async function createFixture(station, jsonFile) {
    var raw = path.join(dataDir, `${station}.raw.parquet`);
    await data.query(`COPY (
        SELECT UNNEST(rows, recursive := true) FROM read_json('${path.resolve(jsonFile)}')
    ) TO '${raw}' (FORMAT parquet)`);
    await data.normalize(raw, data.stationFile(station));
    fs.rmSync(raw);
}

describe('controllers', function() {
    before(async function() {
        for (var station of Object.keys(fixtures)) {
            await createFixture(station, fixtures[station]);
        }
    });

    after(function() {
        fs.rmSync(dataDir, { recursive: true, force: true });
    });

    describe('measurements', function() {
        afterEach(function () {
            Sinon.restore();
        });

        describe('GET /measurements', function() {

            it('mythenquai should return a valid JSON response', function(done) {
                request(server)
                  .get('/measurements/mythenquai')
                  .set('Accept', 'application/json')
                  .expect('Content-Type', /json/)
                  .expect(200)
                  .end(function(err, res) {
                    should.not.exist(err);

                    res.body.should.not.be.empty;
                    res.body.ok.should.equal(true);
                    res.body.row_count.should.equal(3);
                    res.body.result.length.should.equal(3);
                    res.body.total_count.should.equal(3);

                    var firstResult = res.body.result[0];
                    var keys = Object.keys(firstResult.values);
                    firstResult.station.should.equal('mythenquai');
                    firstResult.timestamp.should.equal('2017-03-30T22:00:00.000Z');
                    keys.length.should.equal(14);

                    firstResult.values.timestamp_cet.value.should.equal('2017-03-31T00:00:00+02:00');
                    firstResult.values.timestamp_cet.unit.should.be.empty;
                    firstResult.values.air_temperature.value.should.equal(11.7);
                    firstResult.values.air_temperature.unit.should.equal('°C');
                    firstResult.values.water_temperature.value.should.equal(11.5);
                    firstResult.values.water_temperature.unit.should.equal('°C');
                    firstResult.values.wind_gust_max_10min.value.should.equal(1.4);
                    firstResult.values.wind_gust_max_10min.unit.should.equal('m/s');
                    firstResult.values.wind_speed_avg_10min.value.should.equal(0.9);
                    firstResult.values.wind_speed_avg_10min.unit.should.equal('m/s');
                    firstResult.values.wind_force_avg_10min.value.should.equal(1);
                    firstResult.values.wind_force_avg_10min.unit.should.equal('bft');
                    firstResult.values.wind_direction.value.should.equal(175);
                    firstResult.values.wind_direction.unit.should.equal('°');
                    firstResult.values.windchill.value.should.equal(11.7);
                    firstResult.values.windchill.unit.should.equal('°C');
                    firstResult.values.barometric_pressure_qfe.value.should.equal(974.6);
                    firstResult.values.barometric_pressure_qfe.unit.should.equal('hPa');
                    firstResult.values.precipitation.value.should.equal(0);
                    firstResult.values.precipitation.unit.should.equal('mm');
                    firstResult.values.dew_point.value.should.equal(8.1);
                    firstResult.values.dew_point.unit.should.equal('°C');
                    firstResult.values.global_radiation.value.should.equal(0);
                    firstResult.values.global_radiation.unit.should.equal('W/m²');
                    firstResult.values.humidity.value.should.equal(78);
                    firstResult.values.humidity.unit.should.equal('%');
                    firstResult.values.water_level.value.should.equal(405.9);
                    firstResult.values.water_level.unit.should.equal('m');

                    done();
                  });
            });

            it('tiefenbrunnen should return ok = false for db error', function(done) {
                Sinon.stub(data, 'query').rejects("Error: DB");

                request(server)
                  .get('/measurements/tiefenbrunnen')
                  .set('Accept', 'application/json')
                  .expect('Content-Type', /json/)
                  .expect(200)
                  .end(function(err, res) {
                    should.not.exist(err);

                    res.body.should.not.be.empty;
                    res.body.ok.should.equal(false);
                    res.body.message.name.should.equal("Error: DB");

                    done();
                  });
            });

            it('tiefenbrunnen should return a valid JSON response', function(done) {
                request(server)
                  .get('/measurements/tiefenbrunnen')
                  .set('Accept', 'application/json')
                  .expect('Content-Type', /json/)
                  .expect(200)
                  .end(function(err, res) {
                    should.not.exist(err);

                    res.body.should.not.be.empty;
                    res.body.ok.should.equal(true);
                    res.body.row_count.should.equal(3);
                    res.body.result.length.should.equal(3);
                    res.body.total_count.should.equal(3);

                    var firstResult = res.body.result[0];
                    var keys = Object.keys(firstResult.values);
                    firstResult.station.should.equal('tiefenbrunnen');
                    firstResult.timestamp.should.equal('2022-03-30T22:00:00.000Z');
                    keys.length.should.equal(14);

                    firstResult.values.timestamp_cet.value.should.equal('2022-03-31T00:00:00+02:00');
                    firstResult.values.timestamp_cet.unit.should.be.empty;
                    firstResult.values.air_temperature.value.should.equal(9);
                    firstResult.values.air_temperature.unit.should.equal('°C');
                    firstResult.values.humidity.value.should.equal(91);
                    firstResult.values.humidity.unit.should.equal('%');
                    firstResult.values.wind_gust_max_10min.value.should.equal(0);
                    firstResult.values.wind_gust_max_10min.unit.should.equal('m/s');
                    firstResult.values.wind_speed_avg_10min.value.should.equal(0);
                    firstResult.values.wind_speed_avg_10min.unit.should.equal('m/s');
                    firstResult.values.wind_force_avg_10min.value.should.equal(0);
                    firstResult.values.wind_force_avg_10min.unit.should.equal('bft');
                    firstResult.values.wind_direction.value.should.equal(0);
                    firstResult.values.wind_direction.unit.should.equal('°');
                    firstResult.values.windchill.value.should.equal(9);
                    firstResult.values.windchill.unit.should.equal('°C');
                    firstResult.values.water_temperature.value.should.equal(10.3);
                    firstResult.values.water_temperature.unit.should.equal('°C');
                    firstResult.values.barometric_pressure_qfe.value.should.equal(952.2);
                    firstResult.values.barometric_pressure_qfe.unit.should.equal('hPa');
                    firstResult.values.dew_point.value.should.equal(7.6);
                    firstResult.values.dew_point.unit.should.equal('°C');

                    should(firstResult.values.water_level.value).be.null();
                    firstResult.values.water_level.unit.should.equal('m');
                    should(firstResult.values.global_radiation.value).be.null();
                    should(firstResult.values.precipitation.value).be.null();

                    done();
                  });
            });


            it('should reject an unknown station', function(done) {
                request(server)
                  .get('/measurements/zuerichhorn')
                  .set('Accept', 'application/json')
                  .expect(400)
                  .end(function(err, res) {
                    should.not.exist(err);
                    done();
                  });
            });

            [
                ['limit above maximum', { limit: 1001 }, 'limit', 'MAXIMUM'],
                ['negative limit', { limit: -1 }, 'limit', 'MINIMUM'],
                ['non-integer limit', { limit: 1.5 }, 'limit', 'INVALID_TYPE'],
                ['non-numeric limit', { limit: 'abc' }, 'limit', 'INVALID_TYPE'],
                ['negative offset', { offset: -1 }, 'offset', 'MINIMUM'],
                ['invalid sort', { sort: 'timestamp_cet; DROP TABLE' }, 'sort', 'PATTERN'],
                ['invalid startDate', { startDate: '2017-13-01' }, 'startDate', 'INVALID_FORMAT'],
                ['invalid endDate', { endDate: 'yesterday' }, 'endDate', 'INVALID_FORMAT'],
                ['date-time as startDate', { startDate: '2017-03-01T00:00:00Z' }, 'startDate', 'INVALID_FORMAT']
            ].forEach(function([title, query, name, code]) {
                it(`should reject ${title}`, function(done) {
                    var spy = Sinon.spy(data, 'query');

                    request(server)
                      .get('/measurements/mythenquai')
                      .query(query)
                      .set('Accept', 'application/json')
                      .expect('Content-Type', /json/)
                      .expect(400)
                      .end(function(err, res) {
                        should.not.exist(err);

                        res.body.message.should.equal('Validation errors');
                        res.body.errors.length.should.equal(1);
                        res.body.errors[0].code.should.equal('INVALID_REQUEST_PARAMETER');
                        res.body.errors[0].name.should.equal(name);
                        res.body.errors[0].errors[0].code.should.equal(code);
                        spy.called.should.be.false();

                        done();
                      });
                });
            });

            it('should report all invalid parameters', function(done) {
                request(server)
                  .get('/measurements/zuerichhorn')
                  .query({ limit: 5000, offset: -2 })
                  .expect(400)
                  .end(function(err, res) {
                    should.not.exist(err);

                    res.body.errors.map((e) => e.name).should.eql(['station', 'limit', 'offset']);
                    res.body.errors[0].in.should.equal('path');
                    res.body.errors[0].errors[0].code.should.equal('ENUM_MISMATCH');

                    done();
                  });
            });

            it('should use the given sort order instead of the default', function(done) {
                var spy = Sinon.spy(data, 'query');

                request(server)
                  .get('/measurements/mythenquai?sort=timestamp_cet%20desc')
                  .expect(200)
                  .end(function(err, res) {
                    should.not.exist(err);

                    var [query, params] = spy.getCall(0).args;
                    query.should.match(/ORDER BY timestamp_cet desc LIMIT \$1 OFFSET \$2$/);
                    params.should.eql([500, 0]);
                    res.body.result[0].timestamp.should.equal('2017-03-30T22:20:00.000Z');

                    done();
                  });
            });

            it('should accept a startDate and endDate parameter', function(done) {
                request(server)
                  .get('/measurements/mythenquai')
                  .query({ startDate: '2017-03-31'})
                  .query({ endDate: '2017-04-01'})
                  .set('Accept', 'application/json')
                  .expect('Content-Type', /json/)
                  .expect(200)
                  .end(function(err, res) {
                    should.not.exist(err);

                    res.body.ok.should.equal(true);
                    res.body.row_count.should.equal(3);
                    res.body.total_count.should.equal(3);

                    done();
                  });
            });

            it('should filter by date in the Europe/Zurich timezone', function(done) {
                // the first fixture row is 2017-03-31 00:00 in Zurich, i.e. 2017-03-30 22:00 UTC
                request(server)
                  .get('/measurements/mythenquai')
                  .query({ startDate: '2017-03-30'})
                  .query({ endDate: '2017-03-31'})
                  .set('Accept', 'application/json')
                  .expect(200)
                  .end(function(err, res) {
                    should.not.exist(err);

                    res.body.ok.should.equal(true);
                    res.body.row_count.should.equal(0);
                    res.body.total_count.should.equal(0);

                    done();
                  });
            });

            it('should accept pagination parameter', function(done) {
                var spy = Sinon.spy(data, 'query');

                request(server)
                  .get('/measurements/mythenquai')
                  .query({ startDate: '2017-03-31'})
                  .query({ endDate: '2017-04-01'})
                  .query({ sort: 'air_temperature desc'})
                  .query({ limit: 2})
                  .query({ offset: 1})
                  .set('Accept', 'application/json')
                  .expect('Content-Type', /json/)
                  .expect(200)
                  .end(function(err, res) {
                    should.not.exist(err);

                    res.body.ok.should.equal(true);
                    res.body.row_count.should.equal(2);
                    res.body.total_count.should.equal(3);
                    var temps = res.body.result.map((r) => r.values.air_temperature.value);
                    temps[0].should.be.aboveOrEqual(temps[1]);

                    var [query, params] = spy.getCall(0).args;
                    query.should.match(/ORDER BY air_temperature desc LIMIT \$3 OFFSET \$4$/);
                    params.should.eql(['2017-03-30T22:00:00.000Z', '2017-03-31T22:00:00.000Z', 2, 1]);

                    done();
                  });
            });

            it('should use default parameters', function(done) {
                var spy = Sinon.spy(data, 'query');

                request(server)
                  .get('/measurements/tiefenbrunnen')
                  .set('Accept', 'application/json')
                  .expect('Content-Type', /json/)
                  .expect(200)
                  .end(function(err, res) {
                    should.not.exist(err);

                    res.body.should.not.be.empty;
                    var [query, params] = spy.getCall(0).args;
                    query.should.match(/ORDER BY timestamp_cet asc LIMIT \$1 OFFSET \$2$/);
                    params.should.eql([500, 0]);

                    done();
                  });
            });

            it('should return an empty array for an empty result', function(done) {
                request(server)
                  .get('/measurements/tiefenbrunnen')
                  .query({ startDate: '2117-03-25'})
                  .query({ endDate: '2117-03-25'})
                  .set('Accept', 'application/json')
                  .expect('Content-Type', /json/)
                  .expect(200)
                  .end(function(err, res) {
                    should.not.exist(err);

                    res.body.should.not.be.empty;
                    res.body.ok.should.equal(true);
                    res.body.result.length.should.equal(0);
                    res.body.row_count.should.equal(0);
                    res.body.total_count.should.equal(0);

                    done();
                  });
            });
        });

        describe('GET /measurements (all stations)', function() {

            it('should return the measurements of all stations', function(done) {
                request(server)
                  .get('/measurements')
                  .set('Accept', 'application/json')
                  .expect('Content-Type', /json/)
                  .expect(200)
                  .end(function(err, res) {
                    should.not.exist(err);

                    res.body.ok.should.equal(true);
                    res.body.row_count.should.equal(6);
                    res.body.total_count.should.equal(6);
                    // default sort order: timestamp_cet asc
                    res.body.result.map((r) => r.station).should.eql([
                        'mythenquai', 'mythenquai', 'mythenquai',
                        'tiefenbrunnen', 'tiefenbrunnen', 'tiefenbrunnen'
                    ]);
                    res.body.result[0].timestamp.should.equal('2017-03-30T22:00:00.000Z');
                    res.body.result[3].timestamp.should.equal('2022-03-30T22:00:00.000Z');

                    var values = res.body.result[0].values;
                    Object.keys(values).length.should.equal(14);
                    should.not.exist(values.station);
                    values.air_temperature.unit.should.equal('°C');
                    values.wind_force_avg_10min.value.should.equal(1);

                    done();
                  });
            });

            it('should sort by station as well to get a stable order', function(done) {
                var spy = Sinon.spy(data, 'query');

                request(server)
                  .get('/measurements')
                  .query({ sort: 'timestamp_cet desc' })
                  .expect(200)
                  .end(function(err, res) {
                    should.not.exist(err);

                    var [query, params] = spy.getCall(0).args;
                    query.should.match(/ORDER BY timestamp_cet desc, station asc LIMIT \$1 OFFSET \$2$/);
                    params.should.eql([500, 0]);
                    res.body.result[0].station.should.equal('tiefenbrunnen');
                    res.body.result[0].timestamp.should.equal('2022-03-30T22:20:00.000Z');

                    done();
                  });
            });

            it('should accept station as sort column', function(done) {
                var spy = Sinon.spy(data, 'query');

                request(server)
                  .get('/measurements')
                  .query({ sort: 'station desc,timestamp_cet asc' })
                  .expect(200)
                  .end(function(err, res) {
                    should.not.exist(err);

                    var [query] = spy.getCall(0).args;
                    query.should.match(/ORDER BY station desc,timestamp_cet asc LIMIT/);
                    res.body.result.map((r) => r.station).should.eql([
                        'tiefenbrunnen', 'tiefenbrunnen', 'tiefenbrunnen',
                        'mythenquai', 'mythenquai', 'mythenquai'
                    ]);

                    done();
                  });
            });

            it('should filter and paginate over all stations', function(done) {
                request(server)
                  .get('/measurements')
                  .query({ startDate: '2017-03-31', endDate: '2022-04-01', limit: 2, offset: 2 })
                  .expect(200)
                  .end(function(err, res) {
                    should.not.exist(err);

                    res.body.ok.should.equal(true);
                    res.body.row_count.should.equal(2);
                    res.body.total_count.should.equal(6);
                    res.body.result.map((r) => r.station).should.eql(['mythenquai', 'tiefenbrunnen']);
                    res.body.result.map((r) => r.timestamp).should.eql([
                        '2017-03-30T22:20:00.000Z', '2022-03-30T22:00:00.000Z'
                    ]);

                    done();
                  });
            });

            it('should validate the parameters', function(done) {
                var spy = Sinon.spy(data, 'query');

                request(server)
                  .get('/measurements')
                  .query({ startDate: 'yesterday', limit: 5000 })
                  .expect(400)
                  .end(function(err, res) {
                    should.not.exist(err);

                    res.body.message.should.equal('Validation errors');
                    res.body.errors.map((e) => e.name).should.eql(['startDate', 'limit']);
                    res.body.errors[0].errors[0].code.should.equal('INVALID_FORMAT');
                    res.body.errors[1].errors[0].code.should.equal('MAXIMUM');
                    spy.called.should.be.false();

                    done();
                  });
            });

            it('should not accept station as sort column for a single station', function(done) {
                request(server)
                  .get('/measurements/mythenquai')
                  .query({ sort: 'station asc' })
                  .expect(400)
                  .end(function(err, res) {
                    should.not.exist(err);

                    res.body.errors[0].name.should.equal('sort');
                    res.body.errors[0].errors[0].code.should.equal('PATTERN');

                    done();
                  });
            });
        });

        describe('buildQuery', function() {
            it('should read from the parquet file of the station', function() {
                var q = measurement.buildQuery('mythenquai', '2022-06-22', '2022-06-23', 'air_temperature desc', 10, 0);
                var file = data.stationFile('mythenquai');
                var table = `(SELECT 'mythenquai' AS station, * FROM read_parquet('${file}'))`;
                q.query.should.equal(
                    `SELECT * FROM ${table} WHERE 1 = 1` +
                    ' AND timestamp_cet >= $1::TIMESTAMPTZ AND timestamp_cet < $2::TIMESTAMPTZ' +
                    ' ORDER BY air_temperature desc LIMIT $3 OFFSET $4'
                );
                q.queryParams.should.eql(['2022-06-21T22:00:00.000Z', '2022-06-22T22:00:00.000Z', 10, 0]);
                q.countQuery.should.equal(
                    `SELECT COUNT(1) AS total_count FROM ${table} WHERE 1 = 1` +
                    ' AND timestamp_cet >= $1::TIMESTAMPTZ AND timestamp_cet < $2::TIMESTAMPTZ'
                );
                q.countParams.should.eql(['2022-06-21T22:00:00.000Z', '2022-06-22T22:00:00.000Z']);
            });

            it('should read from the parquet files of all stations without a station', function() {
                var q = measurement.buildQuery(null, null, null, 'air_temperature desc', 10, 0);
                var table = '(' + Object.keys(data.SOURCES).map((s) =>
                    `SELECT '${s}' AS station, * FROM read_parquet('${data.stationFile(s)}')`
                ).join(' UNION ALL ') + ')';
                q.query.should.equal(
                    `SELECT * FROM ${table} WHERE 1 = 1 ORDER BY air_temperature desc, station asc LIMIT $1 OFFSET $2`
                );
                q.queryParams.should.eql([10, 0]);
                q.countQuery.should.equal(`SELECT COUNT(1) AS total_count FROM ${table} WHERE 1 = 1`);
                q.countParams.should.eql([]);
            });

            it('should reject unknown stations', function() {
                (function() {
                    measurement.buildQuery('mythenquai; DROP', null, null, 'timestamp_cet asc', 10, 0);
                }).should.throw(/Unknown station/);
            });
        });
    });

    describe('data', function() {
        it('should normalize empty strings to NULL and sort by timestamp', async function() {
            var raw = path.join(dataDir, 'raw-strings.parquet');
            var out = path.join(dataDir, 'normalized.parquet');
            await data.query(`COPY (
                SELECT * FROM (VALUES
                    ('2020-01-01T00:10:00Z'::TIMESTAMPTZ, '2020-01-01T00:10:00Z'::TIMESTAMPTZ, 1.5, '', 1.0, 1.0, 1.0, 10, 1.0, '950.1', '', 1.0, '5', 80.0, '405.9'),
                    ('2020-01-01T00:00:00Z'::TIMESTAMPTZ, '2020-01-01T00:00:00Z'::TIMESTAMPTZ, 1.4, '4.2', 1.0, 1.0, 1.0, 20, 1.0, '', '0', 1.0, '', 81.0, '')
                ) t(timestamp_utc, timestamp_cet, air_temperature, water_temperature, wind_gust_max_10min,
                    wind_speed_avg_10min, wind_force_avg_10min, wind_direction, windchill, barometric_pressure_qfe,
                    precipitation, dew_point, global_radiation, humidity, water_level)
            ) TO '${raw}' (FORMAT parquet)`);

            var stats = await data.normalize(raw, out);
            stats.rowCount.should.equal(2);
            stats.latest.toISOString().should.equal('2020-01-01T00:10:00.000Z');

            var rows = await data.query(`SELECT * FROM read_parquet('${out}')`);
            rows[0].timestamp_utc.toISOString().should.equal('2020-01-01T00:00:00.000Z');
            rows[0].water_temperature.should.equal(4.2);
            should(rows[0].barometric_pressure_qfe).be.null();
            should(rows[0].water_level).be.null();
            should(rows[1].water_temperature).be.null();
            rows[1].water_level.should.equal(405.9);
            rows[1].wind_direction.should.equal(10);
        });

        it('should recalculate the wind force in Beaufort from the wind speed', async function() {
            var raw = path.join(dataDir, 'raw-wind.parquet');
            var out = path.join(dataDir, 'normalized-wind.parquet');
            // upstream wind_force_avg_10min contains the speed in m/s (#45), it must be ignored
            var speeds = [0, 0.2, 0.3, 1.5, 1.6, 3.3, 3.4, 5.4, 5.5, 7.9, 8.0, 10.7, 10.8, 13.8, 13.9, 17.1, 17.2, 20.7, 20.8, 24.4, 24.5, 28.4, 28.5, 32.6, 32.7, 40.0];
            var expected = [0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12];
            var values = speeds.map((v, i) => `('2020-01-01T00:00:00Z'::TIMESTAMPTZ + INTERVAL ${i} MINUTE, ${v.toFixed(1)}::DOUBLE, '${v}')`);
            values.push(`('2020-01-02T00:00:00Z'::TIMESTAMPTZ, NULL::DOUBLE, '5.0')`);
            await data.query(`COPY (
                SELECT ts AS timestamp_utc, ts AS timestamp_cet, NULL AS air_temperature, NULL AS water_temperature,
                    NULL AS wind_gust_max_10min, speed AS wind_speed_avg_10min, force AS wind_force_avg_10min,
                    NULL AS wind_direction, NULL AS windchill, NULL AS barometric_pressure_qfe, NULL AS precipitation,
                    NULL AS dew_point, NULL AS global_radiation, NULL AS humidity, NULL AS water_level
                FROM (VALUES ${values.join(', ')}) t(ts, speed, force)
            ) TO '${raw}' (FORMAT parquet)`);
            await data.normalize(raw, out);

            var rows = await data.query(`SELECT wind_speed_avg_10min, wind_force_avg_10min FROM read_parquet('${out}')`);
            rows.length.should.equal(speeds.length + 1);
            rows.slice(0, speeds.length).map((r) => r.wind_force_avg_10min).should.eql(expected);
            should(rows[speeds.length].wind_force_avg_10min).be.null();

            var [type] = await data.query(`SELECT typeof(wind_force_avg_10min) AS t FROM read_parquet('${out}') LIMIT 1`);
            type.t.should.equal('INTEGER');
        });
    });

    describe('stations', function() {
        describe('GET /stations', function() {

            it('should return a valid JSON response', function(done) {
                request(server)
                  .get('/stations')
                  .set('Accept', 'application/json')
                  .expect('Content-Type', /json/)
                  .expect(200)
                  .end(function(err, res) {
                    should.not.exist(err);

                    res.body.should.not.be.empty;
                    res.body.ok.should.equal(true);
                    res.body.result.length.should.equal(2);

                    var firstResult = res.body.result[0];
                    firstResult.slug.should.equal('tiefenbrunnen');
                    firstResult.title.should.equal('Tiefenbrunnen');

                    done();
                  });
            });
        });
    });
});
