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
var weather = require('../../../api/controllers/weather');
var airquality = require('../../../api/controllers/airquality');
var server = require('../../../app');

var fixtures = {
    mythenquai: './test/api/controllers/mythenquai-fixture-2017-03-31.json',
    tiefenbrunnen: './test/api/controllers/tiefenbrunnen-fixture-2022-03-31.json'
};

// weather parquet file with the schema of the upstream file
// (`rows` is an SQL table expression with the columns of the weather data)
async function createWeatherFile(file, rows) {
    var casts = Object.entries(data.VALUE_COLUMNS).map(([col, type]) => `CAST(${col} AS ${type}) AS ${col}`);
    await data.query(`COPY (
        SELECT CAST(timestamp_utc AS TIMESTAMPTZ) AS timestamp_utc,
            CAST(timestamp_cet AS TIMESTAMPTZ) AS timestamp_cet,
            ${casts.join(', ')}
        FROM ${rows}
        ORDER BY timestamp_utc
    ) TO '${file}' (FORMAT parquet)`);
}

// JSON fixture -> parquet like the upstream file
async function createFixture(station, jsonFile) {
    await createWeatherFile(
        data.stationFile(station),
        `(SELECT UNNEST(rows, recursive := true) FROM read_json('${path.resolve(jsonFile)}'))`
    );
}

// raw air quality file in long format, like the upstream file
// (Datum is the start of the hourly interval in UTC+1)
async function createAirqualityRaw(file) {
    await data.query(`COPY (
        SELECT CAST(Datum AS TIMESTAMPTZ) AS Datum, Standort, Parameter, 'h1' AS Intervall, Einheit, Wert, Status
        FROM (VALUES
            ('2026-01-01T01:00:00+01:00', 'Zch_Stampfenbachstrasse', 'NO2', 'µg/m3', 22.0, 'provisorisch'),
            ('2026-01-01T00:00:00+01:00', 'Zch_Stampfenbachstrasse', 'NO2', 'µg/m3', 20.5, 'provisorisch'),
            ('2026-01-01T00:00:00+01:00', 'Zch_Stampfenbachstrasse', 'PM2.5', 'µg/m3', 5.1, 'provisorisch'),
            ('2026-01-01T00:00:00+01:00', 'Zch_Stampfenbachstrasse', 'O3', 'µg/m3', NULL, 'provisorisch'),
            ('2026-01-01T00:00:00+01:00', 'Zch_Schimmelstrasse', 'NO2', 'µg/m3', 40.0, 'provisorisch'),
            ('2026-01-01T00:00:00+01:00', 'Zch_Schimmelstrasse', 'NOx', 'ppb', 30.2, 'provisorisch'),
            ('2026-01-01T00:00:00+01:00', 'Zch_Rosengartenbrücke', 'NO2', 'µg/m3', 99.9, 'provisorisch'),
            ('2025-12-31T23:00:00+01:00', 'Zch_Stampfenbachstrasse', 'NO2', 'µg/m3', 18.0, 'bereinigt'),
            ('2025-12-31T23:00:00+01:00', 'Zch_Stampfenbachstrasse', 'CO', 'mg/m3', 0.4, 'bereinigt'),
            ('2025-07-01T12:00:00+01:00', 'Zch_Heubeeribüel', 'O3', 'µg/m3', 130.5, 'bereinigt'),
            ('2025-07-01T12:00:00+01:00', 'Zch_Heubeeribüel', 'PM10', 'µg/m3', -0.2, 'bereinigt')
        ) t(Datum, Standort, Parameter, Einheit, Wert, Status)
    ) TO '${file}' (FORMAT parquet)`);
}

describe('controllers', function() {
    before(async function() {
        for (var station of Object.keys(fixtures)) {
            await createFixture(station, fixtures[station]);
        }
        var raw = path.join(dataDir, 'airquality.raw.parquet');
        await createAirqualityRaw(raw);
        await data.normalizeAirquality(raw, data.airqualityFile());
        fs.rmSync(raw);
    });

    after(function() {
        fs.rmSync(dataDir, { recursive: true, force: true });
    });

    describe('measurements', function() {
        afterEach(function () {
            Sinon.restore();
        });

        describe('CSV responses', function() {
            const base = 'station,type,timestamp,timestamp_cet';
            const weatherColumns = 'air_temperature,water_temperature,wind_gust_max_10min,wind_speed_avg_10min,' +
                'wind_force_avg_10min,wind_direction,windchill,barometric_pressure_qfe,precipitation,dew_point,' +
                'global_radiation,humidity,water_level';
            const airqualityColumns = 'co,co_status,no,no_status,no2,no2_status,nox,nox_status,o3,o3_status,' +
                'pm10,pm10_status,pm25,pm25_status,so2,so2_status';

            // CSV without quoted fields -> list of objects
            function parse(text) {
                text.endsWith('\r\n').should.equal(true);
                const [header, ...rows] = text.slice(0, -2).split('\r\n').map((line) => line.split(','));
                return rows.map(function(row) {
                    row.length.should.equal(header.length);
                    return Object.fromEntries(header.map((name, idx) => [name, row[idx]]));
                });
            }

            function getCsv(url) {
                return request(server).get(url).expect('Content-Type', /text\/csv/).expect(200);
            }

            it('returns one column per weather value', async function() {
                const res = await getCsv('/measurements/mythenquai.csv?limit=1');
                res.text.split('\r\n')[0].should.equal(`${base},${weatherColumns}`);
                const rows = parse(res.text);
                rows.length.should.equal(1);
                rows[0].should.containEql({
                    station: 'mythenquai',
                    type: 'weather',
                    timestamp: '2017-03-30T22:00:00.000Z',
                    timestamp_cet: '2017-03-31T00:00:00+02:00',
                    air_temperature: '11.7',
                    precipitation: '0'
                });
            });

            it('returns the air quality values with their status', async function() {
                const res = await getCsv('/airquality/stampfenbachstrasse.csv?limit=1&offset=1');
                res.text.split('\r\n')[0].should.equal(`${base},${airqualityColumns}`);
                parse(res.text)[0].should.containEql({
                    timestamp: '2025-12-31T23:00:00.000Z',
                    no2: '20.5',
                    no2_status: 'provisional',
                    co: '',
                    co_status: ''
                });
            });

            it('returns the columns of both types for type=all', async function() {
                const res = await getCsv('/measurements.csv');
                res.text.split('\r\n')[0].should.equal(`${base},${weatherColumns},${airqualityColumns}`);
                const rows = parse(res.text);
                rows.filter((r) => r.type === 'weather').every((r) => r.no2 === '').should.equal(true);
                const airqualityRows = rows.filter((r) => r.type === 'airquality');
                airqualityRows.length.should.be.above(0);
                airqualityRows.every((r) => r.air_temperature === '').should.equal(true);
            });

            it('only returns the columns of the requested type', async function() {
                const res = await getCsv('/measurements.csv?type=airquality');
                res.text.split('\r\n')[0].should.equal(`${base},${airqualityColumns}`);
            });

            it('returns just the header for an empty page', async function() {
                const res = await getCsv('/weather.csv?offset=100000');
                res.text.should.equal(`${base},${weatherColumns}\r\n`);
            });

            ['/measurements', '/measurements/mythenquai', '/weather', '/weather/mythenquai',
                '/airquality', '/airquality/stampfenbachstrasse'].forEach(function(url) {
                it(`${url} supports the extensions and the Accept header`, async function() {
                    const csv = await getCsv(`${url}.csv?limit=2`);
                    const accept = await request(server).get(`${url}?limit=2`).set('Accept', 'text/csv')
                        .expect('Content-Type', /text\/csv/).expect(200);
                    accept.text.should.equal(csv.text);
                    accept.headers.vary.should.match(/Accept/);

                    const json = await request(server).get(`${url}.json?limit=2`)
                        .expect('Content-Type', /json/).expect(200);
                    const defaultFormat = await request(server).get(`${url}?limit=2`).set('Accept', '*/*')
                        .expect('Content-Type', /json/).expect(200);
                    json.body.should.eql(defaultFormat.body);
                });
            });

            it('prefers the extension over the Accept header', async function() {
                await request(server).get('/weather.json?limit=1').set('Accept', 'text/csv')
                    .expect('Content-Type', /json/).expect(200);
                await request(server).get('/weather.csv?limit=1').set('Accept', 'application/json')
                    .expect('Content-Type', /text\/csv/).expect(200);
            });

            it('rejects unknown extensions', async function() {
                await request(server).get('/measurements.xml').expect(404);
                await request(server).get('/measurements/mythenquai.xml').expect(400);
            });

            it('returns validation errors as JSON', async function() {
                await request(server).get('/airquality.csv?limit=5000').expect('Content-Type', /json/).expect(400);
                await request(server).get('/measurements/unknown.csv').expect('Content-Type', /json/).expect(400);
                await request(server).get('/measurements/mythenquai.csv?sort=no2').expect('Content-Type', /json/).expect(400);
            });

            it('returns an empty field for a missing timestamp', async function() {
                const stub = Sinon.stub(data, 'query');
                stub.onFirstCall().resolves([{ station: 'mythenquai', timestamp_utc: null, timestamp_cet: null, air_temperature: 1.5 }]);
                stub.onSecondCall().resolves([{ total_count: 1n }]);
                const res = await getCsv('/weather/mythenquai.csv');
                parse(res.text)[0].should.containEql({ timestamp: '', timestamp_cet: '', air_temperature: '1.5' });
            });

            it('responds with an error if the query fails', async function() {
                Sinon.stub(console, 'error');
                Sinon.stub(data, 'query').rejects(new Error('query failed'));
                const res = await request(server).get('/weather.csv').expect('Content-Type', /json/).expect(500);
                res.body.ok.should.equal(false);
            });

            it('responds with an error if the CSV can not be created', async function() {
                Sinon.stub(console, 'error');
                const stub = Sinon.stub(data, 'query');
                stub.onFirstCall().resolves([{ station: 'mythenquai', timestamp_utc: 'not a date', timestamp_cet: null }]);
                stub.onSecondCall().resolves([{ total_count: 1n }]);
                const res = await request(server).get('/weather.csv').expect('Content-Type', /json/).expect(500);
                res.body.should.eql({ ok: false, message: 'Internal server error' });
            });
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
                  .expect(500)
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

        describe('GET /measurements?type=weather', function() {

            it('should return the measurements of all stations', function(done) {
                request(server)
                  .get('/measurements')
                  .query({ type: 'weather' })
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
                  .query({ type: 'weather', sort: 'timestamp_cet desc' })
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
                  .query({ type: 'weather', sort: 'station desc,timestamp_cet asc' })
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
                  .query({ type: 'weather', startDate: '2017-03-31', endDate: '2022-04-01', limit: 2, offset: 2 })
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
                  .query({ type: 'weather', startDate: 'yesterday', limit: 5000 })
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

        describe('buildQuery (weather)', function() {
            it('should read from the parquet file of the station', function() {
                var q = weather.buildQuery('mythenquai', '2022-06-22', '2022-06-23', 'air_temperature desc', 10, 0);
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
                var q = weather.buildQuery(null, null, null, 'air_temperature desc', 10, 0);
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
                    weather.buildQuery('mythenquai; DROP', null, null, 'timestamp_cet asc', 10, 0);
                }).should.throw(/Unknown station/);
            });
        });

        describe('GET /measurements/{station} (air quality station)', function() {

            it('should return the air quality measurements', function(done) {
                request(server)
                  .get('/measurements/stampfenbachstrasse')
                  .expect('Content-Type', /json/)
                  .expect(200)
                  .end(function(err, res) {
                    should.not.exist(err);

                    res.body.ok.should.equal(true);
                    res.body.total_count.should.equal(3);
                    // default sort order of /measurements: timestamp_cet asc
                    res.body.result.map((r) => r.timestamp).should.eql([
                        '2025-12-31T22:00:00.000Z', '2025-12-31T23:00:00.000Z', '2026-01-01T00:00:00.000Z'
                    ]);
                    var result = res.body.result[1];
                    result.station.should.equal('stampfenbachstrasse');
                    result.type.should.equal('airquality');
                    Object.keys(result.values).should.eql(['timestamp_cet', 'co', 'no', 'no2', 'nox', 'o3', 'pm10', 'pm25', 'so2']);
                    result.values.no2.should.eql({ value: 20.5, unit: 'µg/m³', status: 'provisional' });

                    done();
                  });
            });

            it('should return the same entries as /airquality/{station}', function(done) {
                request(server)
                  .get('/measurements/stampfenbachstrasse')
                  .query({ sort: 'timestamp_cet desc' })
                  .expect(200)
                  .end(function(err, res) {
                    should.not.exist(err);
                    request(server)
                      .get('/airquality/stampfenbachstrasse')
                      .expect(200)
                      .end(function(err2, res2) {
                        should.not.exist(err2);
                        res.body.should.eql(res2.body);
                        done();
                      });
                  });
            });

            it('should sort by a pollutant', function(done) {
                request(server)
                  .get('/measurements/stampfenbachstrasse')
                  .query({ sort: 'no2 desc' })
                  .expect(200)
                  .end(function(err, res) {
                    should.not.exist(err);
                    res.body.result.map((r) => r.values.no2.value).should.eql([22, 20.5, 18]);
                    done();
                  });
            });

            [
                ['a weather column for an air quality station', 'stampfenbachstrasse', 'air_temperature desc'],
                ['a pollutant for a weather station', 'mythenquai', 'pm10 desc'],
                ['station for a single station', 'stampfenbachstrasse', 'station asc']
            ].forEach(function([title, station, sort]) {
                it(`should reject ${title} as sort column`, function(done) {
                    var spy = Sinon.spy(data, 'query');

                    request(server)
                      .get(`/measurements/${station}`)
                      .query({ sort: sort })
                      .expect('Content-Type', /json/)
                      .expect(400)
                      .end(function(err, res) {
                        should.not.exist(err);

                        res.body.message.should.equal('Validation errors');
                        res.body.errors.length.should.equal(1);
                        res.body.errors[0].code.should.equal('INVALID_REQUEST_PARAMETER');
                        res.body.errors[0].name.should.equal('sort');
                        res.body.errors[0].path.should.eql(['paths', '/measurements/{station}{format}', 'get', 'parameters', '4']);
                        res.body.errors[0].errors[0].code.should.equal('PATTERN');
                        spy.called.should.be.false();

                        done();
                      });
                });
            });

            it('should report the pattern of the type of the station', function(done) {
                request(server)
                  .get('/measurements/mythenquai')
                  .query({ sort: 'pm10 desc' })
                  .expect(400)
                  .end(function(err, res) {
                    should.not.exist(err);
                    res.body.errors[0].errors[0].message.should.equal(
                        'String does not match pattern ^((timestamp_cet|timestamp_utc|air_temperature|water_temperature|wind_gust_max_10min|wind_speed_avg_10min|wind_force_avg_10min|wind_direction|windchill|barometric_pressure_qfe|precipitation|dew_point|global_radiation|humidity|water_level) ?(asc|desc)?,?)*$: pm10 desc'
                    );
                    done();
                  });
            });

            it('should return type = weather for a weather station', function(done) {
                request(server)
                  .get('/measurements/tiefenbrunnen')
                  .expect(200)
                  .end(function(err, res) {
                    should.not.exist(err);
                    res.body.result.every((r) => r.type === 'weather').should.be.true();
                    done();
                  });
            });
        });

        describe('GET /measurements?type=...', function() {

            it('should return all stations by default', function(done) {
                request(server)
                  .get('/measurements')
                  .expect(200)
                  .end(function(err, res) {
                    should.not.exist(err);
                    res.body.total_count.should.equal(11);
                    // default sort order of /measurements: timestamp_cet asc
                    res.body.result.map((r) => `${r.type}:${r.station}`).slice(0, 4).should.eql([
                        'weather:mythenquai', 'weather:mythenquai', 'weather:mythenquai', 'weather:tiefenbrunnen'
                    ]);
                    res.body.result[10].station.should.equal('stampfenbachstrasse');
                    done();
                  });
            });

            it('should only return the weather stations with type=weather', function(done) {
                request(server)
                  .get('/measurements')
                  .query({ type: 'weather' })
                  .expect(200)
                  .end(function(err, res) {
                    should.not.exist(err);
                    res.body.total_count.should.equal(6);
                    res.body.result.every((r) => r.type === 'weather').should.be.true();
                    done();
                  });
            });

            it('should return the air quality stations with type=airquality', function(done) {
                request(server)
                  .get('/measurements')
                  .query({ type: 'airquality' })
                  .expect(200)
                  .end(function(err, res) {
                    should.not.exist(err);
                    res.body.total_count.should.equal(5);
                    res.body.result.every((r) => r.type === 'airquality').should.be.true();
                    // default sort order of /measurements: timestamp_cet asc
                    res.body.result[0].station.should.equal('heubeeribueel');
                    done();
                  });
            });

            it('should return all stations with type=all', function(done) {
                request(server)
                  .get('/measurements')
                  .query({ type: 'all', sort: 'timestamp_cet desc' })
                  .expect(200)
                  .end(function(err, res) {
                    should.not.exist(err);

                    res.body.ok.should.equal(true);
                    res.body.total_count.should.equal(11);
                    res.body.result.map((r) => `${r.type}:${r.station}`).should.eql([
                        'airquality:stampfenbachstrasse',
                        'airquality:schimmelstrasse',
                        'airquality:stampfenbachstrasse',
                        'airquality:stampfenbachstrasse',
                        'airquality:heubeeribueel',
                        'weather:tiefenbrunnen',
                        'weather:tiefenbrunnen',
                        'weather:tiefenbrunnen',
                        'weather:mythenquai',
                        'weather:mythenquai',
                        'weather:mythenquai'
                    ]);
                    // only the values of the type of the station
                    Object.keys(res.body.result[0].values).should.eql(['timestamp_cet', 'co', 'no', 'no2', 'nox', 'o3', 'pm10', 'pm25', 'so2']);
                    Object.keys(res.body.result[5].values).length.should.equal(14);
                    should.not.exist(res.body.result[5].values.no2);
                    res.body.result[5].values.air_temperature.unit.should.equal('°C');

                    done();
                  });
            });

            it('should accept the columns of both types as sort columns with type=all', function(done) {
                request(server)
                  .get('/measurements')
                  .query({ type: 'all', sort: 'no2 desc,air_temperature desc', limit: 2 })
                  .expect(200)
                  .end(function(err, res) {
                    should.not.exist(err);
                    res.body.result.map((r) => r.values.no2.value).should.eql([40, 22]);
                    done();
                  });
            });

            [
                [{ type: 'weather', sort: 'pm10 desc' }, 'sort', 'PATTERN'],
                [{ sort: 'station asc; DROP' }, 'sort', 'PATTERN'],
                [{ type: 'airquality', sort: 'air_temperature desc' }, 'sort', 'PATTERN'],
                [{ type: 'pollen' }, 'type', 'ENUM_MISMATCH']
            ].forEach(function([query, name, code]) {
                it(`should reject ${JSON.stringify(query)}`, function(done) {
                    request(server)
                      .get('/measurements')
                      .query(query)
                      .expect(400)
                      .end(function(err, res) {
                        should.not.exist(err);
                        res.body.errors.length.should.equal(1);
                        res.body.errors[0].name.should.equal(name);
                        res.body.errors[0].errors[0].code.should.equal(code);
                        done();
                      });
                });
            });
        });

        describe('buildQuery (all types)', function() {
            it('should combine the weather and air quality data', function() {
                var q = measurement.buildQuery(null, null, null, 'timestamp_cet desc', 10, 0);
                q.query.should.equal(
                    `SELECT * FROM (SELECT * FROM ${weather.stationTable(null)} UNION ALL BY NAME SELECT * FROM ${data.airqualitySource(null)})` +
                    ' WHERE 1 = 1 ORDER BY timestamp_cet desc, station asc LIMIT $1 OFFSET $2'
                );
            });
        });
    });

    describe('weather', function() {
        afterEach(function () {
            Sinon.restore();
        });

        describe('GET /weather/{station}', function() {

            it('should return the weather measurements, latest first', function(done) {
                request(server)
                  .get('/weather/mythenquai')
                  .expect('Content-Type', /json/)
                  .expect(200)
                  .end(function(err, res) {
                    should.not.exist(err);

                    res.body.ok.should.equal(true);
                    res.body.total_count.should.equal(3);
                    // default sort order: timestamp_cet desc
                    res.body.result.map((r) => r.timestamp).should.eql([
                        '2017-03-30T22:20:00.000Z', '2017-03-30T22:10:00.000Z', '2017-03-30T22:00:00.000Z'
                    ]);
                    res.body.result[0].station.should.equal('mythenquai');
                    res.body.result[0].type.should.equal('weather');
                    Object.keys(res.body.result[0].values).length.should.equal(14);

                    done();
                  });
            });

            it('should return the same entries as /measurements/{station}', function(done) {
                request(server)
                  .get('/weather/tiefenbrunnen')
                  .query({ sort: 'timestamp_cet asc' })
                  .expect(200)
                  .end(function(err, res) {
                    should.not.exist(err);
                    request(server)
                      .get('/measurements/tiefenbrunnen')
                      .expect(200)
                      .end(function(err2, res2) {
                        should.not.exist(err2);
                        res.body.should.eql(res2.body);
                        done();
                      });
                  });
            });

            it('should reject an air quality station', function(done) {
                request(server)
                  .get('/weather/stampfenbachstrasse')
                  .expect(400)
                  .end(function(err, res) {
                    should.not.exist(err);
                    res.body.errors[0].name.should.equal('station');
                    res.body.errors[0].errors[0].code.should.equal('ENUM_MISMATCH');
                    done();
                  });
            });

            it('should reject a pollutant as sort column', function(done) {
                request(server)
                  .get('/weather/mythenquai')
                  .query({ sort: 'no2 desc' })
                  .expect(400)
                  .end(function(err, res) {
                    should.not.exist(err);
                    res.body.errors[0].name.should.equal('sort');
                    res.body.errors[0].errors[0].code.should.equal('PATTERN');
                    done();
                  });
            });
        });

        describe('GET /weather (all stations)', function() {

            it('should return the measurements of all weather stations', function(done) {
                var spy = Sinon.spy(data, 'query');

                request(server)
                  .get('/weather')
                  .expect(200)
                  .end(function(err, res) {
                    should.not.exist(err);

                    var [query] = spy.getCall(0).args;
                    query.should.match(/ORDER BY timestamp_cet desc, station asc LIMIT \$1 OFFSET \$2$/);
                    res.body.total_count.should.equal(6);
                    res.body.result.every((r) => r.type === 'weather').should.be.true();
                    res.body.result[0].station.should.equal('tiefenbrunnen');

                    done();
                  });
            });
        });
    });

    describe('data', function() {
        it('should accept a weather file with the upstream schema', async function() {
            var file = path.join(dataDir, 'check-ok.parquet');
            await createWeatherFile(file, `(
                SELECT * FROM read_parquet('${data.stationFile('mythenquai')}')
            )`);
            var stats = await data.checkWeather(file);
            stats.rowCount.should.equal(3);
            stats.latest.toISOString().should.equal('2017-03-30T22:20:00.000Z');
        });

        it('should reject a weather file with numeric columns stored as text', async function() {
            var file = path.join(dataDir, 'check-text.parquet');
            await data.query(`COPY (
                SELECT * REPLACE (CAST(water_level AS VARCHAR) AS water_level)
                FROM read_parquet('${data.stationFile('mythenquai')}')
            ) TO '${file}' (FORMAT parquet)`);
            await data.checkWeather(file).should.be.rejectedWith(/water_level: expected DOUBLE, got VARCHAR/);
        });

        it('should reject a weather file with a missing column', async function() {
            var file = path.join(dataDir, 'check-missing.parquet');
            await data.query(`COPY (
                SELECT * EXCLUDE (wind_force_avg_10min)
                FROM read_parquet('${data.stationFile('mythenquai')}')
            ) TO '${file}' (FORMAT parquet)`);
            await data.checkWeather(file).should.be.rejectedWith(/wind_force_avg_10min: expected BIGINT, got no column/);
        });
    });

    describe('airquality', function() {
        afterEach(function () {
            Sinon.restore();
        });

        describe('GET /airquality/{station}', function() {

            it('should return a valid JSON response', function(done) {
                request(server)
                  .get('/airquality/stampfenbachstrasse')
                  .set('Accept', 'application/json')
                  .expect('Content-Type', /json/)
                  .expect(200)
                  .end(function(err, res) {
                    should.not.exist(err);

                    res.body.ok.should.equal(true);
                    res.body.row_count.should.equal(3);
                    res.body.total_count.should.equal(3);

                    // default sort order: timestamp_cet desc
                    res.body.result.map((r) => r.timestamp).should.eql([
                        '2026-01-01T00:00:00.000Z', '2025-12-31T23:00:00.000Z', '2025-12-31T22:00:00.000Z'
                    ]);

                    var result = res.body.result[1];
                    result.station.should.equal('stampfenbachstrasse');
                    Object.keys(result.values).should.eql(['timestamp_cet', 'co', 'no', 'no2', 'nox', 'o3', 'pm10', 'pm25', 'so2']);
                    result.values.timestamp_cet.should.eql({ value: '2026-01-01T00:00:00+01:00', unit: '', status: 'ok' });
                    result.values.no2.should.eql({ value: 20.5, unit: 'µg/m³', status: 'provisional' });
                    result.values.pm25.should.eql({ value: 5.1, unit: 'µg/m³', status: 'provisional' });
                    // measured, but no valid value
                    result.values.o3.should.eql({ value: null, unit: 'µg/m³', status: 'provisional' });
                    // not measured
                    result.values.co.should.eql({ value: null, unit: 'mg/m³', status: null });
                    result.values.nox.unit.should.equal('ppb');

                    var oldest = res.body.result[2];
                    oldest.values.no2.should.eql({ value: 18, unit: 'µg/m³', status: 'validated' });
                    oldest.values.co.should.eql({ value: 0.4, unit: 'mg/m³', status: 'validated' });

                    done();
                  });
            });

            it('should return the timestamp_cet in the Europe/Zurich timezone', function(done) {
                request(server)
                  .get('/airquality/heubeeribueel')
                  .expect(200)
                  .end(function(err, res) {
                    should.not.exist(err);

                    res.body.row_count.should.equal(1);
                    var result = res.body.result[0];
                    result.timestamp.should.equal('2025-07-01T11:00:00.000Z');
                    result.values.timestamp_cet.value.should.equal('2025-07-01T13:00:00+02:00');
                    result.values.o3.value.should.equal(130.5);
                    result.values.pm10.value.should.equal(-0.2);

                    done();
                  });
            });

            it('should filter by date in the Europe/Zurich timezone', function(done) {
                request(server)
                  .get('/airquality/stampfenbachstrasse')
                  .query({ startDate: '2026-01-01', sort: 'timestamp_cet asc' })
                  .expect(200)
                  .end(function(err, res) {
                    should.not.exist(err);

                    res.body.total_count.should.equal(2);
                    res.body.result.map((r) => r.values.timestamp_cet.value).should.eql([
                        '2026-01-01T00:00:00+01:00', '2026-01-01T01:00:00+01:00'
                    ]);

                    done();
                  });
            });

            it('should sort by a pollutant', function(done) {
                request(server)
                  .get('/airquality/stampfenbachstrasse')
                  .query({ sort: 'no2 desc' })
                  .expect(200)
                  .end(function(err, res) {
                    should.not.exist(err);

                    res.body.result.map((r) => r.values.no2.value).should.eql([22, 20.5, 18]);

                    done();
                  });
            });

            it('should validate the parameters', function(done) {
                var spy = Sinon.spy(data, 'query');

                request(server)
                  .get('/airquality/stampfenbachstrasse')
                  .query({ sort: 'air_temperature desc', limit: 5000 })
                  .expect(400)
                  .end(function(err, res) {
                    should.not.exist(err);

                    res.body.message.should.equal('Validation errors');
                    res.body.errors.map((e) => e.name).should.eql(['sort', 'limit']);
                    res.body.errors[0].errors[0].code.should.equal('PATTERN');
                    spy.called.should.be.false();

                    done();
                  });
            });

            it('should reject an unknown station', function(done) {
                request(server)
                  .get('/airquality/mythenquai')
                  .expect(400)
                  .end(function(err, res) {
                    should.not.exist(err);

                    res.body.errors[0].name.should.equal('station');
                    res.body.errors[0].errors[0].code.should.equal('ENUM_MISMATCH');

                    done();
                  });
            });

            it('should return ok = false for db error', function(done) {
                Sinon.stub(data, 'query').rejects("Error: DB");

                request(server)
                  .get('/airquality/schimmelstrasse')
                  .expect(500)
                  .end(function(err, res) {
                    should.not.exist(err);

                    res.body.ok.should.equal(false);
                    res.body.message.name.should.equal("Error: DB");

                    done();
                  });
            });
        });

        describe('GET /airquality (all stations)', function() {

            it('should return the measurements of all stations', function(done) {
                var spy = Sinon.spy(data, 'query');

                request(server)
                  .get('/airquality')
                  .expect(200)
                  .end(function(err, res) {
                    should.not.exist(err);

                    var [query] = spy.getCall(0).args;
                    query.should.match(/ORDER BY timestamp_cet desc, station asc LIMIT \$1 OFFSET \$2$/);

                    res.body.ok.should.equal(true);
                    res.body.total_count.should.equal(5);
                    // the unknown station (Zch_Rosengartenbrücke) is dropped
                    res.body.result.map((r) => r.station).should.eql([
                        'stampfenbachstrasse', 'schimmelstrasse', 'stampfenbachstrasse',
                        'stampfenbachstrasse', 'heubeeribueel'
                    ]);
                    res.body.result[0].timestamp.should.equal('2026-01-01T00:00:00.000Z');
                    res.body.result[1].timestamp.should.equal('2025-12-31T23:00:00.000Z');
                    res.body.result[1].values.nox.value.should.equal(30.2);

                    done();
                  });
            });

            it('should filter and paginate over all stations', function(done) {
                request(server)
                  .get('/airquality')
                  .query({ startDate: '2026-01-01', endDate: '2026-01-02', sort: 'station asc,timestamp_cet asc', limit: 2, offset: 1 })
                  .expect(200)
                  .end(function(err, res) {
                    should.not.exist(err);

                    res.body.total_count.should.equal(3);
                    res.body.row_count.should.equal(2);
                    res.body.result.map((r) => `${r.station} ${r.timestamp}`).should.eql([
                        'stampfenbachstrasse 2025-12-31T23:00:00.000Z',
                        'stampfenbachstrasse 2026-01-01T00:00:00.000Z'
                    ]);

                    done();
                  });
            });
        });

        describe('buildQuery', function() {
            it('should read the station from the air quality file', function() {
                var q = airquality.buildQuery('heubeeribueel', null, null, 'o3 desc', 10, 0);
                var table = `(SELECT * FROM read_parquet('${data.airqualityFile()}') WHERE station = 'heubeeribueel')`;
                q.query.should.equal(`SELECT * FROM ${table} WHERE 1 = 1 ORDER BY o3 desc LIMIT $1 OFFSET $2`);
            });

            it('should reject unknown stations', function() {
                (function() {
                    airquality.buildQuery("x' OR 1=1", null, null, 'timestamp_cet asc', 10, 0);
                }).should.throw(/Unknown station/);
            });
        });

        describe('normalizeAirquality', function() {
            it('should pivot the pollutants to columns', async function() {
                var raw = path.join(dataDir, 'raw-airquality.parquet');
                var out = path.join(dataDir, 'normalized-airquality.parquet');
                await createAirqualityRaw(raw);

                var stats = await data.normalizeAirquality(raw, out);
                stats.rowCount.should.equal(5);
                stats.latest.toISOString().should.equal('2026-01-01T00:00:00.000Z');

                var rows = await data.query(`SELECT * FROM read_parquet('${out}')`);
                rows.map((r) => r.station).should.eql([
                    'heubeeribueel', 'stampfenbachstrasse', 'schimmelstrasse', 'stampfenbachstrasse', 'stampfenbachstrasse'
                ]);
                Object.keys(rows[0]).should.eql([
                    'station', 'timestamp_utc', 'timestamp_cet',
                    'co', 'co_status', 'no', 'no_status', 'no2', 'no2_status', 'nox', 'nox_status',
                    'o3', 'o3_status', 'pm10', 'pm10_status', 'pm25', 'pm25_status', 'so2', 'so2_status'
                ]);
                rows[2].no2.should.equal(40);
                rows[2].nox.should.equal(30.2);
                rows[2].no2_status.should.equal('provisional');
                should(rows[2].o3).be.null();
                should(rows[2].o3_status).be.null();
                rows[1].co_status.should.equal('validated');
            });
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
                    res.body.result.length.should.equal(6);

                    var firstResult = res.body.result[0];
                    firstResult.slug.should.equal('tiefenbrunnen');
                    firstResult.title.should.equal('Tiefenbrunnen');
                    firstResult.type.should.equal('weather');

                    res.body.result.map((s) => `${s.type}:${s.slug}`).should.eql([
                        'weather:tiefenbrunnen',
                        'weather:mythenquai',
                        'airquality:stampfenbachstrasse',
                        'airquality:schimmelstrasse',
                        'airquality:rosengartenstrasse',
                        'airquality:heubeeribueel'
                    ]);
                    res.body.result[5].title.should.equal('Heubeeribüel');

                    done();
                  });
            });

            it('should filter by type', function(done) {
                request(server)
                  .get('/stations')
                  .query({ type: 'airquality' })
                  .expect(200)
                  .end(function(err, res) {
                    should.not.exist(err);

                    res.body.ok.should.equal(true);
                    res.body.result.length.should.equal(4);
                    res.body.result.every((s) => s.type === 'airquality').should.be.true();

                    done();
                  });
            });

            it('should reject an unknown type', function(done) {
                request(server)
                  .get('/stations')
                  .query({ type: 'pollen' })
                  .expect(400)
                  .end(function(err, res) {
                    should.not.exist(err);

                    res.body.errors[0].name.should.equal('type');
                    res.body.errors[0].errors[0].code.should.equal('ENUM_MISMATCH');

                    done();
                  });
            });
        });
    });
});
