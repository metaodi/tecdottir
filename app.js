'use strict';

var SwaggerUi = require('swagger-ui-express');
var app = require('express')();
var swagger = require('./api/helpers/swagger');
var data = require('./api/helpers/data');

module.exports = app; // for testing

var swaggerDocument = swagger.load();

// API routes with request validation (see api/swagger/swagger.yaml)
app.use(swagger.router(swaggerDocument));

// raw swagger definition
app.get('/swagger', swagger.rawHandler(swaggerDocument));

// add swagger ui
var options = {
    docExpansion: "full",
    tryItOutEnabled: true,
    syntaxHighlight: false,
    url: swaggerDocument.servers[0].url + "/swagger"
};
var customCss = '#header { display: none }';
var port = process.env.PORT || 10010;
app.use('/docs', SwaggerUi.serve, function (req, res) {
    var doc = swaggerDocument;
    var docOptions = options;
    // override config for localhost
    if (req.get('Host').includes('localhost')) {
        doc = Object.assign({}, swaggerDocument, {
            servers: [{ url: `http://localhost:${port}`, description: 'Local server' }]
        });
        docOptions = Object.assign({}, options, { url: `http://localhost:${port}/swagger` });
    }
    var handler = SwaggerUi.setup(doc, false, docOptions, customCss);
    handler(req, res);
});

//redirect root to /docs
app.get('/', function (req, res) {
    res.redirect('/docs')
})

//this is needed to avoid EADDRINUSE errors
//see http://www.marcusoft.net/2015/10/eaddrinuse-when-watching-tests-with-mocha-and-supertest.html
if (require.main === module) {
    // download the parquet files now and refresh them periodically
    data.start();
    app.listen(port, function () {
        console.log(`tecdottir listening on port ${port}`);
    });
}
