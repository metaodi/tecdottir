[![Build Status](https://github.com/metaodi/tecdottir/actions/workflows/build.yml/badge.svg)](https://github.com/metaodi/tecdottir/actions/workflows/build.yml)

# tecdottir

tecdottir is a REST API for the **weather data of Lake Zurich** and the **air quality data of the City of Zurich**, based on [Open Data Zurich](https://data.stadt-zuerich.ch).

* API: https://tecdottir.metaodi.ch
* Interactive documentation (Swagger UI): https://tecdottir.metaodi.ch/docs
* OpenAPI definition: https://tecdottir.metaodi.ch/swagger

```bash
curl "https://tecdottir.metaodi.ch/weather/mythenquai?limit=1"
```

```json
{
  "ok": true,
  "total_count": 1009092,
  "row_count": 1,
  "result": [
    {
      "station": "mythenquai",
      "type": "weather",
      "timestamp": "2026-12-15T09:10:00.000Z",
      "values": {
        "timestamp_cet": { "value": "2026-12-15T10:10:00+01:00", "unit": "", "status": "ok" },
        "air_temperature": { "value": 9.3, "unit": "°C", "status": "ok" },
        "water_temperature": { "value": 7.5, "unit": "°C", "status": "ok" },
        "water_level": { "value": 405.92, "unit": "m", "status": "ok" },
        "...": {}
      }
    }
  ]
}
```

## Endpoints

| Endpoint | Description |
|---|---|
| `GET /weather` | Weather data of both weather stations |
| `GET /weather/{station}` | Weather data of one station (`tiefenbrunnen` or `mythenquai`) |
| `GET /airquality` | Air quality data of all stations |
| `GET /airquality/{station}` | Air quality data of one station |
| `GET /stations` | List of all stations (filter with `?type=weather` or `?type=airquality`) |
| `GET /measurements` | Data of all stations (weather and air quality), only one type with `?type=weather` or `?type=airquality` |
| `GET /measurements/{station}` | Data of any station: weather data for a weather station, air quality data for an air quality station |

Every entry of the result has a field `type` (`weather` or `airquality`) that tells which values it contains.
`/measurements` and `/measurements/{station}` sort the result by `timestamp_cet asc` (oldest first) if no `sort` parameter is given, as in the first versions of the API.

All measurement endpoints support these query parameters:

| Parameter | Description |
|---|---|
| `startDate` | Only values from this date on (`YYYY-MM-DD`, inclusive, local time Europe/Zurich) |
| `endDate` | Only values before this date (`YYYY-MM-DD`, exclusive), e.g. `startDate=2026-07-01&endDate=2026-07-02` returns one day |
| `sort` | Column(s) to sort by, followed by `asc` or `desc`, separated by comma, e.g. `air_temperature desc,timestamp_cet asc`. Only the columns of the type of the station are allowed. Default: `timestamp_cet desc` for `/weather` and `/airquality`, `timestamp_cet asc` for `/measurements` |
| `limit` | Number of rows to return (default `500`, maximum `1000`) |
| `offset` | Number of rows to skip, for pagination (compare with `total_count` in the response) |

Every value in the response is an object with `value`, `unit` and `status`. Values that were not measured are `null`.

### Formats (JSON and CSV)

The default format is JSON. All measurement endpoints are available as CSV as well, either with the extension `.csv` or with the header `Accept: text/csv`:

```bash
curl "https://tecdottir.metaodi.ch/weather/mythenquai.csv?limit=24" -o mythenquai.csv
curl -H "Accept: text/csv" "https://tecdottir.metaodi.ch/airquality?limit=24" -o airquality.csv
```

The extension (`.json` or `.csv`) takes precedence over the header. The query parameters are the same for both formats.

The CSV has one row per measurement and one column per value:

| Data | Columns |
|---|---|
| all | `station`, `type`, `timestamp` (UTC), `timestamp_cet` (local time Europe/Zurich) |
| weather | one column per [measured value](#measured-values), e.g. `air_temperature` |
| air quality | one column per pollutant, followed by its status, e.g. `no2`, `no2_status` |

`/measurements.csv` contains the columns of both types, use `?type=weather` or `?type=airquality` to only get one of them.
Values that were not measured are empty, the units are not part of the CSV (see the tables below). Use the JSON format to get the `total_count`.
Errors and `/stations` are always JSON.

### Download the whole time series

The API returns at most 1000 rows per request. For the whole time series use the Parquet files of Open Data Zurich directly, the API is based on the same files:

| Data | Parquet file |
|---|---|
| Weather, Mythenquai | [messwerte_mythenquai_seit2007-heute.parquet](https://data.stadt-zuerich.ch/dataset/sid_wapo_wetterstationen/download/messwerte_mythenquai_seit2007-heute.parquet) |
| Weather, Tiefenbrunnen | [messwerte_tiefenbrunnen_seit2007-heute.parquet](https://data.stadt-zuerich.ch/dataset/sid_wapo_wetterstationen/download/messwerte_tiefenbrunnen_seit2007-heute.parquet) |
| Air quality, all stations | [ugz_ogd_air_h1.parquet](https://data.stadt-zuerich.ch/dataset/ugz_luftschadstoffmessung_stundenwerte/download/ugz_ogd_air_h1.parquet) |

They can be queried with e.g. [DuckDB](https://duckdb.org), without downloading them first:

```sql
SELECT date_trunc('month', timestamp_cet) AS month, avg(water_temperature) AS water_temperature
FROM 'https://data.stadt-zuerich.ch/dataset/sid_wapo_wetterstationen/download/messwerte_mythenquai_seit2007-heute.parquet'
GROUP BY month
ORDER BY month;
```

The weather files have the same value columns as the API. The air quality file has a different format: one row per station, pollutant and hour, with German column names (`Datum`, `Standort`, `Parameter`, `Intervall`, `Einheit`, `Wert`, `Status`).

## Weather stations

The City of Zurich (water police, *Wasserschutzpolizei*) operates two weather stations by Tecson at Lake Zurich.
They measure a new value every **10 minutes**, the data is available since **April 2007** on `/weather`
([source](https://data.stadt-zuerich.ch/dataset/sid_wapo_wetterstationen)).

| Station | Location | Live view |
|---|---|---|
| `tiefenbrunnen` | Water police building at Tiefenbrunnen, east shore of the lake | [tecson-data.ch](https://www.tecson-data.ch/zurich/tiefenbrunnen/index.php) |
| `mythenquai` | Harbour Enge at Mythenquai, west shore of the lake | [tecson-data.ch](https://www.tecson-data.ch/zurich/mythenquai/index.php) |

### Measured values

| Value | Unit | Description | Tiefenbrunnen | Mythenquai |
|---|---|---|:---:|:---:|
| `timestamp_cet` | | Local time of the measurement (Europe/Zurich), the field `timestamp` of the result is in UTC | ✓ | ✓ |
| `air_temperature` | °C | Air temperature, measured 2 m above ground | ✓ | ✓ |
| `water_temperature` | °C | Water temperature, measured 1 m below the surface | ✓ | ✓ |
| `wind_gust_max_10min` | m/s | Strongest wind gust within the 10 minute interval (× 3.6 = km/h) | ✓ | ✓ |
| `wind_speed_avg_10min` | m/s | Average wind speed within the 10 minute interval | ✓ | ✓ |
| `wind_force_avg_10min` | bft | Average wind force on the Beaufort scale (0–12) | ✓ | ✓ |
| `wind_direction` | ° | Direction the wind comes from: 0/360 = north, 90 = east, 180 = south, 270 = west (0 mostly means no wind) | ✓ | ✓ |
| `windchill` | °C | Felt temperature, combines air temperature and wind speed | ✓ | ✓ |
| `barometric_pressure_qfe` | hPa | Air pressure at station level (QFE, about 406 m a.s.l.), add about 47 hPa for the pressure at sea level (QNH) | ✓ | ✓ |
| `precipitation` | mm | Precipitation sum (1 mm = 1 litre per m²) | – | ✓ |
| `dew_point` | °C | Temperature at which the air would be saturated with water vapour | ✓ | ✓ |
| `global_radiation` | W/m² | Global (solar) radiation | – | ✓ |
| `humidity` | % | Relative humidity | ✓ | ✓ |
| `water_level` | m | Water level of Lake Zurich in metres above sea level | – | ✓ |

According to Open Data Zurich some values of Mythenquai (water temperature, precipitation, water level and global radiation) are missing for a longer period until 2022 because of construction work, and some data is missing from March to May 2023 because of technical problems.

## Air quality stations

The hourly [air quality measurements of the City of Zurich](https://data.stadt-zuerich.ch/dataset/ugz_luftschadstoffmessung_stundenwerte) are available since **1983** on `/airquality`.
The values are updated hourly (about 30 minutes after the full hour).

| Station | Name |
|---|---|
| `stampfenbachstrasse` | Stampfenbachstrasse |
| `schimmelstrasse` | Schimmelstrasse |
| `rosengartenstrasse` | Rosengartenstrasse |
| `heubeeribueel` | Heubeeribüel |

### Measured pollutants

All values are hourly means, the timestamp is the start of the hourly interval.
Not every station measures every pollutant, missing values are `null`.

| Value | Unit | Description |
|---|---|---|
| `no2` | µg/m³ | Nitrogen dioxide |
| `no` | µg/m³ | Nitric oxide |
| `nox` | ppb | Nitrogen oxides (NO + NO2) |
| `o3` | µg/m³ | Ozone |
| `pm10` | µg/m³ | Particulate matter < 10 µm |
| `pm25` | µg/m³ | Fine particulate matter < 2.5 µm |
| `co` | mg/m³ | Carbon monoxide (only historic data) |
| `so2` | µg/m³ | Sulphur dioxide (only historic data) |

The `status` of a value is `validated` (checked, will not change anymore) or `provisional` (not yet validated, may contain outliers, e.g. the values of the current year).

## Showcases

Projects based on this API are shown.

* [**Zürichhorn**](https://editioneffet.ch/03069/zuerichhorn.html): map of Zürichhorn with temperature and wind by [Markus Steiger](https://github.com/01241)
* [Dimitrios Koulialias](https://www.linkedin.com/in/dimitrios-koulialias-ph-d) published an article about his [**vizualization of the lake water level**](https://medium.com/python-in-plain-english/periodic-monitoring-of-lake-water-levels-using-python-and-render-ef46cf5b9f28?sk=b5ef950f37e7144324ace68817e1e33b) (Medium) using the Tecdottir API and Python


(if you want on the list, create an issue or PR to add your project)

## Development

The app requires Node.js 22 or newer. Install the dependencies with:

```bash
npm install
```

The API is defined in `api/swagger/swagger.yaml` (OpenAPI 3.0).
This file is the single source of the API: the routes and the validation of the request parameters (see `api/helpers/swagger.js`) are generated from it, and it is served on `/swagger` and as Swagger UI on `/docs`.
To add or change an endpoint, edit the definition (e.g. with the [Swagger Editor](https://editor.swagger.io/)), set `x-swagger-router-controller` and `operationId` to the controller module in `api/controllers` and its function.

See below how to run the app locally.

## Tests

To run the tests, use the following command:

```bash
npm test
```

## Data

The API reads the parquet files from Open Data Zurich ([weather](https://data.stadt-zuerich.ch/dataset/sid_wapo_wetterstationen), [air quality](https://data.stadt-zuerich.ch/dataset/ugz_luftschadstoffmessung_stundenwerte)) with [DuckDB](https://duckdb.org/), there is no database.

On startup and then every 10 minutes the app downloads the files of the weather stations (see `api/helpers/data.js`) to `data/<station>.parquet` and uses them as they are (typed columns, sorted by timestamp and split into row groups, so DuckDB can skip most of the file when filtering by date). After each download the columns and their types are checked: if the schema of a file has changed, the download is rejected and the previous file is kept.

The air quality data is updated hourly (about 30 minutes after the full hour), therefore the app downloads it on startup and then every hour and rewrites it to `data/airquality.parquet`:

* the upstream file has one row per station, pollutant and hour, it is pivoted to one row per station and hour with a value column (e.g. `no2`) and a status column (e.g. `no2_status`) per pollutant
* the status `bereinigt` is mapped to `validated`, `provisorisch` to `provisional`
* the timestamp is the start of the hourly interval

The following environment variables can be used to configure the app:

| Variable | Default | Description |
|---|---|---|
| `PORT` | `10010` | Port of the HTTP server |
| `DATA_DIR` | `./data` | Directory of the local parquet files |
| `REFRESH_INTERVAL_MINUTES` | `10` | Interval to download the weather data (`0` = only on startup) |
| `AIRQUALITY_REFRESH_INTERVAL_MINUTES` | `60` | Interval to download the air quality data (`0` = only on startup) |
| `DUCKDB_MEMORY_LIMIT` | `256MB` | Memory limit of DuckDB |
| `DUCKDB_THREADS` | `2` | Number of threads used by DuckDB |

To run the app locally, use:

```bash
npm start
```

## Deployment

The app runs on [fly.io](https://fly.io) (see `fly.toml` and `Dockerfile`).
A GitHub Action deploys the app when a new release is created; it needs a `FLY_API_TOKEN` secret (create one with `fly tokens create deploy -a tecdottir`).

To deploy manually:

```bash
fly deploy
```

## Create a new release

1. Update the version number in `package.json` (and `package-lock.json`, e.g. with `npm version 3.1.0 --no-git-tag-version`), the API definition uses it as well
1. Update the `CHANGELOG.md`
1. Push code to GitHub
1. Create a new release on GitHub
1. Wait for the GitHub Action to deploy the app to fly.io
