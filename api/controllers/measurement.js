const _ = require('lodash');
const Moment = require('moment-timezone');
const data = require('../helpers/data');

exports.measurements = measurements;
exports.allMeasurements = measurements; // GET /measurements (all stations)
exports.stations = stations;
exports.buildQuery = buildQuery;

function parseNumber(parseFn) {
    return (v) => (v === null || typeof v === 'undefined') ? null : parseFn(v);
}

var keyMapping = {
    'timestamp_cet': {
        unit: '',
        parseFn: (v) => (v === null) ? null : Moment(v).tz('Europe/Zurich').format()
    },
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

function measurements(req, res) {
  queryDatabase(req.swagger.params)
   .then(result => {
     res.json(result);
   })
}

async function queryDatabase(params) {
  // without a station (GET /measurements) the measurements of all stations are returned
  var station = params.station ? params.station.value : null;
  var startDate = params.startDate.value;
  var endDate = params.endDate.value;
  var sort = params.sort.value || 'timestamp_cet desc';
  // this is to avoid a BC-break, before introducing the sort value
  // the result was always sorted by `timestamp_cet asc`, but we want to
  // use `timestamp_cet desc` as default value on Swagger UI
  if (!params.sort.raw) {
      sort = 'timestamp_cet asc';
  }
  var limit = (typeof params.limit.value !== 'undefined') ? params.limit.value : 500;
  var offset = params.offset.value || 0;

  try {
      var queryObj = buildQuery(station, startDate, endDate, sort, limit, offset);
      const {query, countQuery, queryParams, countParams} = queryObj;

      await data.ready();
      const rows = await data.query(query, queryParams);
      const countRows = await data.query(countQuery, countParams);
      var container = _.map(rows, function(row) {
          return {
              'station': row['station'],
              'timestamp': row['timestamp_utc'],
              'values': _.mapValues(_.omit(row, ['station', 'timestamp_utc']), function(element, attr) {
                  var config = configFor(attr, keyMapping);
                  return {
                      'value': config.parseFn(element),
                      'unit': config.unit,
                      'status': 'ok'
                  };
              })
          }
      });
      return {
          ok: true,
          total_count: Number(countRows[0]['total_count']),
          row_count: rows.length,
          result: container
      };
  } catch (err) {
    console.error(err.stack)
    return {
        ok: false,
        message: err
    };
  }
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
    var table = stationTable(station);
    var query = `SELECT * FROM ${table} WHERE 1 = 1`;
    var countQuery = `SELECT COUNT(1) AS total_count FROM ${table} WHERE 1 = 1`;
    var params = [];
    var countParams = [];

    if (startDate) {
        var startDateObj = Moment(startDate).tz('Europe/Zurich').startOf('day').toISOString();
        const sc = params.push(startDateObj);
        query = `${query} AND timestamp_cet >= $${sc}::TIMESTAMPTZ`
        const csc = countParams.push(startDateObj)
        countQuery = `${countQuery} AND timestamp_cet >= $${csc}::TIMESTAMPTZ`
    }
    if (endDate) {
        var endDateObj = Moment(endDate).tz('Europe/Zurich').startOf('day').toISOString();
        const ec = params.push(endDateObj);
        query = `${query} AND timestamp_cet < $${ec}::TIMESTAMPTZ`;
        const cec = countParams.push(endDateObj)
        countQuery = `${countQuery} AND timestamp_cet < $${cec}::TIMESTAMPTZ`
    }

    // measurements of different stations have the same timestamps,
    // sort by station as well to get a stable order (needed for pagination)
    if (!station && !/(^|,)\s*station\b/.test(sort)) {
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
    }
}

function stations(req, res) {
    var result = {
        ok: true,
        result: [
            {
                slug: 'tiefenbrunnen', 
                title: 'Tiefenbrunnen'
            },
            {
                slug: 'mythenquai',
                title: 'Mythenquai'
            }
        ]
    };
    res.json(result);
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
