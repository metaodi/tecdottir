[![Build Status](https://github.com/metaodi/tecdottir/actions/workflows/build.yml/badge.svg)](https://github.com/metaodi/tecdottir/actions/workflows/build.yml)

# tecdottir

This is a project to get measurements from tecson meteo stations.

The City of Zurich has two such stations:

* [Tiefenbrunnen](https://www.tecson-data.ch/zurich/tiefenbrunnen/index.php)
* [Mythenquai](https://www.tecson-data.ch/zurich/mythenquai/index.php)

The data is available as [CSV from Open Data Zurich](https://data.stadt-zuerich.ch/dataset/sid_wapo_wetterstationen).

tecdottir is an API based on this data.

Additionally the API provides the hourly [air quality measurements of the City of Zurich](https://data.stadt-zuerich.ch/dataset/ugz_luftschadstoffmessung_stundenwerte) (since 1983) of the stations Stampfenbachstrasse, Schimmelstrasse, Rosengartenstrasse and Heubeeribüel on `/airquality`.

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

On startup and then every 10 minutes the app downloads both files (see `api/helpers/data.js`) and rewrites them to `data/<station>.parquet`:

* numeric columns are cast to numbers (missing values are empty strings in the source files)
* rows are sorted by timestamp and split into row groups of 50'000 rows, so DuckDB can skip most of the file when filtering by date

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
