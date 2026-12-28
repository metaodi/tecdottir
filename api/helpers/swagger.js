'use strict';

// Routing and request validation based on the OpenAPI 3.0 definition in
// api/swagger/swagger.yaml (replaces swagger-node / swagger-express-mw).
//
// For every operation in the definition an express route is registered that
//
//   * validates the path and query parameters (type, format, enum, pattern,
//     minimum, maximum) and responds with HTTP 400 if they are invalid,
//     parameters can be local references, e.g. `$ref: "#/components/parameters/limit"`,
//   * sets `req.swagger.params.<name>.value` (with type coercion and default
//     value) and `req.swagger.params.<name>.raw` (the value of the request),
//   * supports an optional format at the end of the path: `/weather{format}` is
//     available as `/weather` and with every value of the enum of the parameter
//     `format` (e.g. `/weather.csv`), `req.swagger.params.format.raw` is undefined
//     if the request has no format,
//   * calls the function `operationId` of the module
//     `api/controllers/<x-swagger-router-controller>`.
//
// The error responses have the same format as the ones of swagger-node, which
// was used before (the API was defined in Swagger 2.0 then).

const fs = require('fs');
const path = require('path');
const express = require('express');
const cors = require('cors');
const yaml = require('js-yaml');

const DEFINITION_FILE = path.join(__dirname, '..', 'swagger', 'swagger.yaml');
const PACKAGE_VERSION = require('../../package.json').version;
const CONTROLLERS_DIR = path.join(__dirname, '..', 'controllers');
const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch'];

// properties of the JSON schema of a parameter, in this order (the order
// determines the order of the validation errors)
const SCHEMA_PROPERTIES = [
    'allowEmptyValue', 'default', 'description', 'enum', 'exclusiveMaximum',
    'exclusiveMinimum', 'format', 'items', 'maxItems', 'maxLength', 'maximum',
    'minItems', 'minLength', 'minimum', 'multipleOf', 'pattern', 'type', 'uniqueItems'
];

// optional format at the end of a path, e.g. `/weather{format}`
const FORMAT_SUFFIX = /\{format\}$/;

// full-date from RFC 3339
const DATE_REGEXP = /^\d{4}-([0]\d|1[012])-(0[1-9]|[12]\d|3[01])$/;

// Loads the definition, `info.version` is set to the version of package.json
function load(file) {
    var definition = yaml.load(fs.readFileSync(file || DEFINITION_FILE, 'utf8'));
    definition.info = Object.assign({}, definition.info, { version: PACKAGE_VERSION });
    return definition;
}

// JSON type of a value as reported in validation errors
function typeOf(value) {
    if (value === null) {
        return 'null';
    }
    if (Array.isArray(value)) {
        return 'array';
    }
    if (typeof value === 'number') {
        if (Number.isFinite(value)) {
            return (value % 1 === 0) ? 'integer' : 'number';
        }
        return Number.isNaN(value) ? 'not-a-number' : 'unknown-number';
    }
    return typeof value;
}

function format(template, params) {
    return params.reduce(function (message, param, idx) {
        var t = typeOf(param);
        var text = (t === 'object' || t === 'null') ? JSON.stringify(param) : param;
        return message.replace(`{${idx}}`, text);
    }, template);
}

function conversionError(code, message) {
    var err = new TypeError(message);
    err.code = code;
    return err;
}

// Converts the raw request value to the type of the parameter.
// Throws an error with `code` INVALID_TYPE or INVALID_FORMAT if this fails.
function convert(schema, raw) {
    var value = raw;
    if (typeof value === 'undefined') {
        return value;
    }
    switch (schema.type) {
    case 'integer':
    case 'number':
        if (typeof value !== 'number') {
            if (typeof value === 'string' && value.trim().length === 0) {
                value = NaN;
            }
            value = Number(value);
            if (Number.isNaN(value)) {
                throw conversionError('INVALID_TYPE', `Expected type ${schema.type} but found type ${typeof raw}`);
            }
        }
        break;
    case 'string':
        if (schema.format === 'date') {
            value = (typeof raw === 'string' && DATE_REGEXP.test(raw)) ? new Date(raw) : null;
            if (value === null || isNaN(value.getTime())) {
                throw conversionError('INVALID_FORMAT', `Object didn't pass validation for format ${schema.format}: ${raw}`);
            }
        } else if (typeof value !== 'string') {
            throw conversionError('INVALID_TYPE', `Expected type string but found type ${typeof raw}`);
        }
        break;
    }
    return value;
}

// JSON schema validation of a converted value, returns a list of errors
function validateSchema(schema, value) {
    var errors = [];
    function addError(code, template, params) {
        var err = { code: code, params: params, message: format(template, params), path: [] };
        if (schema.description) {
            err.description = schema.description;
        }
        errors.push(err);
    }

    var keys = Object.keys(schema);
    if (schema.type) {
        keys.splice(keys.indexOf('type'), 1);
        var actualType = typeOf(value);
        if (actualType !== schema.type && (actualType !== 'integer' || schema.type !== 'number')) {
            addError('INVALID_TYPE', 'Expected type {0} but found type {1}', [schema.type, actualType]);
        }
    }

    var validators = {
        enum: function () {
            if (schema.enum.indexOf(value) === -1) {
                addError('ENUM_MISMATCH', 'No enum match for: {0}', [value]);
            }
        },
        pattern: function () {
            if (typeof value === 'string' && !RegExp(schema.pattern).test(value)) {
                addError('PATTERN', 'String does not match pattern {0}: {1}', [schema.pattern, value]);
            }
        },
        maximum: function () {
            if (typeof value !== 'number') {
                return;
            }
            if (schema.exclusiveMaximum !== true && value > schema.maximum) {
                addError('MAXIMUM', 'Value {0} is greater than maximum {1}', [value, schema.maximum]);
            } else if (schema.exclusiveMaximum === true && value >= schema.maximum) {
                addError('MAXIMUM_EXCLUSIVE', 'Value {0} is equal or greater than exclusive maximum {1}', [value, schema.maximum]);
            }
        },
        minimum: function () {
            if (typeof value !== 'number') {
                return;
            }
            if (schema.exclusiveMinimum !== true && value < schema.minimum) {
                addError('MINIMUM', 'Value {0} is less than minimum {1}', [value, schema.minimum]);
            } else if (schema.exclusiveMinimum === true && value <= schema.minimum) {
                addError('MINIMUM_EXCLUSIVE', 'Value {0} is equal or less than exclusive minimum {1}', [value, schema.minimum]);
            }
        }
    };
    // same order as z-schema (used by swagger-node): last keyword first
    for (var idx = keys.length - 1; idx >= 0; idx--) {
        if (validators[keys[idx]]) {
            validators[keys[idx]]();
        }
    }
    return errors;
}

// schema of a parameter, the description of the parameter is added to it
// (it is included in the validation errors)
function parameterSchema(paramDef) {
    var source = Object.assign({
        allowEmptyValue: paramDef.allowEmptyValue,
        description: paramDef.description
    }, paramDef.schema);
    var schema = {};
    SCHEMA_PROPERTIES.forEach(function (name) {
        if (typeof source[name] !== 'undefined') {
            schema[name] = source[name];
        }
    });
    return schema;
}

function rawValue(req, paramDef) {
    switch (paramDef.in) {
    case 'path':
        return req.params[paramDef.name];
    case 'query':
        return req.query[paramDef.name];
    case 'header':
        return req.get(paramDef.name);
    default:
        throw new Error(`Parameters in ${paramDef.in} are not supported`);
    }
}

// Returns { value, raw, error } for a parameter, `paramPath` is the path of the
// parameter in the definition (reported in the validation errors)
function parseParameter(req, paramDef, paramPath) {
    var schema = parameterSchema(paramDef);
    var raw = rawValue(req, paramDef);
    var value;
    var error;

    try {
        value = convert(schema, raw);
        if (typeof value === 'undefined') {
            value = schema.default;
        }
        if (paramDef.required === true && typeof value === 'undefined') {
            error = { code: 'REQUIRED', message: 'Value is required but was not provided', path: [] };
        } else if (typeof value !== 'undefined' && !(value instanceof Date) &&
                   !(schema.allowEmptyValue === true && value === '')) {
            var schemaErrors = validateSchema(schema, value);
            if (schemaErrors.length > 0) {
                error = {
                    message: 'Value failed JSON Schema validation',
                    errors: schemaErrors,
                    path: paramPath
                };
            }
        }
    } catch (err) {
        if (!err.code) {
            throw err;
        }
        error = { code: err.code, message: err.message, path: [] };
    }

    if (error) {
        error = {
            code: 'INVALID_REQUEST_PARAMETER',
            errors: error.errors || [{ code: error.code, message: error.message, path: error.path }],
            in: paramDef.in,
            message: `Invalid parameter (${paramDef.name}): ${error.message}`,
            name: paramDef.name,
            path: error.path
        };
    }
    return { value: value, raw: raw, error: error };
}

// Returns { params, errors } for the parameters of an operation
function parseParameters(req, parameters, schemaPath) {
    var params = {};
    var errors = [];
    parameters.forEach(function (paramDef, idx) {
        var result = parseParameter(req, paramDef, schemaPath.concat([String(idx)]));
        if (result.error) {
            errors.push(result.error);
        }
        params[paramDef.name] = { value: result.value, raw: result.raw, schema: paramDef };
    });
    return { params: params, errors: errors };
}

// Validates the parameter `name` of the current request again, with the
// properties of `schema` replacing the ones of the definition. This is used
// for rules that depend on another parameter (e.g. the allowed sort columns
// depend on the station). Returns the validation errors (an empty array if valid).
function revalidate(req, name, schema) {
    var idx = req.swagger.parameters.findIndex((p) => p.name === name);
    if (idx === -1) {
        throw new Error(`Unknown parameter: ${name}`);
    }
    var original = req.swagger.parameters[idx];
    var paramDef = Object.assign({}, original, { schema: Object.assign({}, original.schema, schema) });
    var result = parseParameter(req, paramDef, req.swagger.schemaPath.concat([String(idx)]));
    return result.error ? [result.error] : [];
}

function sendValidationErrors(res, errors) {
    sendJson(res, 400, JSON.stringify({ message: 'Validation errors', errors: errors }));
}

function sendJson(res, statusCode, body) {
    res.statusCode = statusCode;
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Length', Buffer.byteLength(body));
    res.end(body);
}

// resolve a local reference like `#/components/parameters/limit`
function resolveRef(definition, object) {
    if (!object || !object.$ref) {
        return object;
    }
    if (!object.$ref.startsWith('#/')) {
        throw new Error(`Only local references are supported: ${object.$ref}`);
    }
    var resolved = object.$ref.slice(2).split('/').reduce(function (o, key) {
        return o && o[key.replace(/~1/g, '/').replace(/~0/g, '~')];
    }, definition);
    if (!resolved) {
        throw new Error(`Reference not found: ${object.$ref}`);
    }
    return resolved;
}

// convert a swagger path (`/measurements/{station}`) to an express path (`/measurements/:station`)
function expressPath(swaggerPath) {
    return swaggerPath.replace(/\{([^}]+)\}/g, ':$1');
}

// values of the parameter `format` if the path ends with `{format}`
function formats(swaggerPath, parameters) {
    if (!FORMAT_SUFFIX.test(swaggerPath)) {
        return [];
    }
    return parameters.find((p) => p.name === 'format').schema.enum;
}

// Express router for all operations of the definition
function router(definition) {
    var r = express.Router();

    Object.keys(definition.paths).forEach(function (swaggerPath) {
        var pathItem = definition.paths[swaggerPath];
        var operations = METHODS.filter((m) => pathItem[m]);
        if (operations.length === 0) {
            return;
        }
        var controllers = {};
        var parameters = {};
        operations.forEach(function (method) {
            parameters[method] = (pathItem[method].parameters || []).map((p) => resolveRef(definition, p));
            var name = pathItem[method]['x-swagger-router-controller'] || pathItem['x-swagger-router-controller'];
            controllers[method] = require(path.join(CONTROLLERS_DIR, name));
        });

        // the paths with a format must be registered first, otherwise
        // `mythenquai.csv` would be the value of the parameter `station`
        var basePath = expressPath(swaggerPath.replace(FORMAT_SUFFIX, ''));
        formats(swaggerPath, parameters[operations[0]]).concat([undefined]).forEach(function (format) {
            r.all(basePath + (format || ''), function (req, res, next) {
                var operation = pathItem[req.method.toLowerCase()];
                if (!operation && req.method !== 'OPTIONS') {
                    var err = new Error(`Path [${swaggerPath}] defined in Swagger, but ${req.method} operation is not.`);
                    err.statusCode = err.status = 405;
                    res.setHeader('Allow', operations.map((m) => m.toUpperCase()).sort().join(', '));
                    return next(err);
                }
                next();
            }, cors(), function (req, res, next) {
                var method = req.method.toLowerCase();
                var operation = pathItem[method];
                var schemaPath = ['paths', swaggerPath, method, 'parameters'];
                if (format) {
                    req.params.format = format;
                }
                var result = parseParameters(req, parameters[method], schemaPath);
                if (result.errors.length > 0) {
                    return sendValidationErrors(res, result.errors);
                }
                req.swagger = {
                    params: result.params,
                    operation: operation,
                    parameters: parameters[method],
                    schemaPath: schemaPath
                };
                controllers[method][operation.operationId](req, res, next);
            });
        });
    });

    return r;
}

// drop all `x-` extensions (and objects marked as `x-private`) from the definition
function publicDefinition(object) {
    if (Array.isArray(object)) {
        return object.map(publicDefinition).filter((v) => typeof v !== 'undefined');
    }
    if (object && typeof object === 'object') {
        if (object['x-private']) {
            return undefined;
        }
        var result = {};
        Object.keys(object).forEach(function (key) {
            if (!key.startsWith('x-')) {
                var v = publicDefinition(object[key]);
                if (typeof v !== 'undefined') {
                    result[key] = v;
                }
            }
        });
        return result;
    }
    return object;
}

// handler to serve the raw definition (as YAML if requested, JSON otherwise)
function rawHandler(definition) {
    var filtered = publicDefinition(definition);
    var json = JSON.stringify(filtered, null, 2);
    var yamlText = yaml.dump(filtered, { indent: 2 });
    return function (req, res) {
        var accept = req.headers['accept'];
        if (accept && accept.indexOf('yaml') !== -1) {
            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/yaml');
            res.setHeader('Content-Length', Buffer.byteLength(yamlText));
            res.end(yamlText);
        } else {
            sendJson(res, 200, json);
        }
    };
}

module.exports = {
    load,
    router,
    rawHandler,
    parseParameters,
    revalidate,
    sendValidationErrors
};
