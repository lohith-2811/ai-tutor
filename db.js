// backend/db.js

const mongoose = require('mongoose');

/**
 * Connects to MongoDB and starts the Express server upon success.
 * @param {object} app The Express application instance.
 * @param {number} port The port the server should listen on.
 * @param {string} uri The MongoDB connection URI.
 */
const connectDB = (app, port, uri) => {
    mongoose.connect(uri)
        .then(() => {
            console.log('✅ MongoDB successfully connected!');
            
            // Start the server ONLY if the database connection is successful
            app.listen(port, () => {
                console.log(`🚀 Server running on port: ${port}`);
            });
        })
        .catch(err => {
            console.error('❌ MongoDB connection error:', err);
            // Exit process with failure if DB connection fails
            process.exit(1); 
        });
};

module.exports = connectDB;