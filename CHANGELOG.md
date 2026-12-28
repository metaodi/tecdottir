# Changelog
All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](http://keepachangelog.com/) and this project follows [Semantic Versioning](http://semver.org/).

## [Unreleased][unreleased]

## [5.1.0] - 2026-12-28
### Changed
- The format is part of the paths in the API definition (e.g. `/weather/{station}{format}`), so it can be selected in the Swagger UI. The paths without a format and the `Accept` header still work, but clients that are generated from the definition get the additional parameter `format`. The `path` in validation errors refers to the new paths of the definition

## [5.0.0] - 2026-12-28
### Added
- CSV format for all measurement endpoints: use the extension `.csv` (e.g. `/measurements.csv` or `/weather/mythenquai.csv`) or the header `Accept: text/csv`. The CSV has one row per measurement and one column per value, JSON is still the default (also available with the extension `.json`) (#43, #94). Thanks to [wujianyu-type](https://github.com/wujianyu-type) for the contribution!
- Documentation: links to the Parquet files of Open Data Zurich to download the whole time series (#43)

### Changed
- **If the data can not be queried, the measurement endpoints respond with HTTP status 500 instead of 200** (the body with `ok: false` is the same as before)
- The parquet files of the weather stations are used as they are downloaded from Open Data Zurich, they are no longer rewritten: Open Data Zurich now publishes them with typed columns, sorted and split into row groups. After each download the schema is checked, a file with an unexpected schema is rejected and the previous file is kept
- `wind_force_avg_10min` is taken from the source file, it is no longer calculated by the API: Open Data Zurich now publishes the wind force on the Beaufort scale (#45)

## [4.0.0] - 2026-12-17
### Added
- New endpoints `GET /weather` and `GET /weather/{station}` with the weather measurements (like `/airquality` for the air quality measurements), sorted by `timestamp_cet desc` if no `sort` parameter is given
- `GET /measurements/{station}` accepts the air quality stations as well and returns their air quality measurements (the weather stations return the same result as before)
- New parameter `type` for `GET /measurements`: `all` (default), `weather` or `airquality`
- Every entry of the result has a new field `type` (`weather` or `airquality`)

### Changed
- **`GET /measurements` returns the measurements of all stations (weather and air quality) by default**, use `?type=weather` for the result of before (only the weather stations). `/measurements/{station}` is not affected
- The weather controller is moved to `api/controllers/weather.js`, `api/controllers/measurement.js` dispatches by the type of the station
- The sort columns of `/measurements` are checked against the type of the requested station(s), the error response is the same as for the other validation errors

## [3.2.0] - 2026-12-15
### Changed
- Improved documentation: the README and the API definition (Swagger UI on `/docs`) describe the stations, every measured value (unit, meaning, which station measures it), the query parameters and contain examples

## [3.1.0] - 2026-12-14
### Added
- New endpoint `GET /measurements` to query the measurements of all stations at once (same parameters as `/measurements/{station}`, `station` can be used as sort column) (#27)
- The `station` of a measurement is declared as enum in the API definition
- The request validation supports local references (`$ref`) to parameters, the common parameters are defined in `components/parameters`
- New endpoints `GET /airquality` and `GET /airquality/{station}` with the hourly air quality measurements of the City of Zurich since 1983 (stations Stampfenbachstrasse, Schimmelstrasse, Rosengartenstrasse and Heubeeribüel, pollutants CO, NO, NO2, NOx, O3, PM10, PM2.5 and SO2). The status of a value is `validated` or `provisional`. The data is downloaded every hour (`AIRQUALITY_REFRESH_INTERVAL_MINUTES`) (#7)
- `GET /stations` returns the air quality stations as well, every station has a new field `type` (`weather` or `airquality`), the new parameter `type` filters the stations by type

### Changed
- The query logic of the measurement endpoints is moved to `api/helpers/measurements.js`, so that it can be shared with the air quality endpoints
- DuckDB writes temporary files (when a query exceeds `DUCKDB_MEMORY_LIMIT`) to `DATA_DIR/.duckdb_tmp` instead of `.tmp` in the working directory, which is not writable in the docker image
- The version of the API definition (`info.version`) is taken from `package.json`, it no longer has to be updated in `api/swagger/swagger.yaml`

## [3.0.0] - 2026-12-14
### Changed
- Move hosting from heroku to fly.io
- Replace the PostgreSQL database with the parquet files of Open Data Zurich, queried with DuckDB
- The app downloads the data every 10 minutes itself, the GitHub Action to update the database is no longer needed
- Replace the unmaintained swagger-node middleware (`swagger-express-mw`) with plain express routes and a small request validation based on `api/swagger/swagger.yaml` (same responses, incl. the validation errors)
- Convert the API definition from Swagger 2.0 to OpenAPI 3.0, `/swagger` now returns the OpenAPI 3.0 definition (#57)
- Fix typos in the API definition (`whether`, `precipitation`)
- Node.js 22 or newer is required, the app is tested on Node.js 22 and 24
- Run the tests with mocha directly (`npm test`), the global `swagger` CLI is no longer needed

### Fixed
- The API definition declares `precipitation`, `global_radiation` and `humidity` as `number` instead of `integer`, as the API returns decimal values (#53)
- `wind_force_avg_10min` is now calculated from `wind_speed_avg_10min` (Beaufort scale, integer). The upstream value is ignored, as it mostly contains the wind speed in m/s instead of Beaufort (#45)

### Removed
- Python scripts and shell scripts to import the CSV files into the database

## [2.0.0] - 2024-10-15
### Changed
- BC-Break: change domain from tecdottir.herokuapp.com to tecdottir.metaodi.ch
- Updated npm dependencies

## [1.5.0] - 2024-08-05
### Changed
- Use new heroku stack, re-deployment

## [1.4.1] - 2022-09-23
### Fixed
- Fixed tests

## [1.4.0] - 2022-09-23
### Changed
- Update npm dependencies
- There are no longer default values for `startDate` and `endDate`, instead they are only added the the WHERE clause in the SQL, if a value is given.

### Fixed
- Fix typo in `setup_local_database.sh`

## [1.3.1] - 2022-06-23
### Fixed
- Make sure tests work even if env variable is missing

## [1.3.0] - 2022-06-23
### Added
- Add instructions to setup a local database

### Changed
- Use `timestamp_cet desc` as default on Swagger UI, but keep `timestamp_cet asc` as default, if no `sort` parameter is given

### Fixed
- Fix sorting as pg does not allow parameters for `ORDER BY`

## [1.2.1] - 2022-06-22
### Fixed
- Disable syntax highlighing to fix slow UI

## [1.2.0] - 2022-06-22
### Added
- New `total_count` field in the response to show how many rows there are meeting the criteria (regardless of the `limit` parameter)

## [1.1.0] - 2022-06-22
### Added
- New `row_count` field in the response to indicate how many rows are being returned
- 3 new query parameters: `sort`, `limit` and `offset`, they can be used for pagination

### Changed
- Add node v16 and v18 to GitHub Action matrix

### Removed
- Unused dependency `nock`

## [1.0.0] - 2022-06-16
### Changed
- BC-Break: format of `timestamp` changed, it is now a valid ISO-8601 string
- Use postgres as a backend (instead of scraping HTML of Tecson)
- The "try-it-out" button is on by default on the Swagger UI
- Updated the tests, use sinon to mock pg

### Added
- Python script to update the postgres db (using GitHub Actions)

## [0.0.7] - 2022-06-07
### Added
- Add CHANGELOG

### Changed
- Update dependencies


## [0.0.6] - 2021-04-15
### Fixed
- Add check to avoid requesting too broad time period


## [0.0.5] - 2021-04-15
### Changed
- Add README section about new release
- Update version number in swagger UI


## [0.0.4] - 2021-04-15
### Changed
- Switch heroku stack
- Update npm dependencies
- Migrate from Travis CI to GitHub Actions


## [0.0.3] - 2020-11-04
### Changed
- security update
- switch from cedar-14 to heroku-18 stack
 

## [0.0.2] - 2020-05-26
### Changed
- Upgrade of all dependencies
- Upgrade to newer version of node

### Fixed
- Fix #11 and indicate _broken_ measurements with a new `status` field (values are either `ok` or `broken`)


## [0.0.1] - 2017-03-28
### Added
- Initial version of tecdottir

# Categories
- `Added` for new features.
- `Changed` for changes in existing functionality.
- `Deprecated` for once-stable features removed in upcoming releases.
- `Removed` for deprecated features removed in this release.
- `Fixed` for any bug fixes.
- `Security` to invite users to upgrade in case of vulnerabilities.

[Unreleased]: https://github.com/metaodi/tecdottir/compare/v5.1.0...HEAD
[5.1.0]: https://github.com/metaodi/tecdottir/compare/v5.0.0...v5.1.0
[5.0.0]: https://github.com/metaodi/tecdottir/compare/v4.0.0...v5.0.0
[4.0.0]: https://github.com/metaodi/tecdottir/compare/v3.2.0...v4.0.0
[3.2.0]: https://github.com/metaodi/tecdottir/compare/v3.1.0...v3.2.0
[3.1.0]: https://github.com/metaodi/tecdottir/compare/v3.0.0...v3.1.0
[3.0.0]: https://github.com/metaodi/tecdottir/compare/v2.0.0...v3.0.0
[2.0.0]: https://github.com/metaodi/tecdottir/compare/v1.5.0...v2.0.0
[1.5.0]: https://github.com/metaodi/tecdottir/compare/v1.4.1...v1.5.0
[1.4.1]: https://github.com/metaodi/tecdottir/compare/v1.4.0...v1.4.1
[1.4.0]: https://github.com/metaodi/tecdottir/compare/v1.3.1...v1.4.0
[1.3.1]: https://github.com/metaodi/tecdottir/compare/v1.3.0...v1.3.1
[1.3.0]: https://github.com/metaodi/tecdottir/compare/v1.2.1...v1.3.0
[1.2.1]: https://github.com/metaodi/tecdottir/compare/v1.2.0...v1.2.1
[1.2.0]: https://github.com/metaodi/tecdottir/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/metaodi/tecdottir/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/metaodi/tecdottir/compare/v0.0.7...v1.0.0
[0.0.7]: https://github.com/metaodi/tecdottir/compare/v0.0.6...v0.0.7
[0.0.6]: https://github.com/metaodi/tecdottir/compare/v0.0.5...v0.0.6
[0.0.5]: https://github.com/metaodi/tecdottir/compare/v0.0.4...v0.0.5
[0.0.4]: https://github.com/metaodi/tecdottir/compare/v0.0.3...v0.0.4
[0.0.3]: https://github.com/metaodi/tecdottir/compare/v0.0.2...v0.0.3
[0.0.2]: https://github.com/metaodi/tecdottir/compare/v0.0.1...v0.0.2
[0.0.1]: https://github.com/metaodi/tecdottir/releases/tag/v0.0.1
