// backend/models/Conversation.js

const mongoose = require('mongoose');

// This schema defines a single message within a conversation
const messageSchema = new mongoose.Schema({
    role: {
        type: String,
        enum: ['user', 'model'], // 'user' is the student, 'model' is the AI tutor
        required: true
    },
    parts: [{ // Using 'parts' to align with Gemini API structure
        text: {
            type: String,
            required: true
        }
    }],
    timestamp: {
        type: Date,
        default: Date.now
    }
});

// This schema defines the entire conversation history for a single user
const conversationSchema = new mongoose.Schema({
    userId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        required: true,
        unique: true, // Each user has only one conversation history document
        index: true
    },
    messages: [messageSchema], // An array of messages
    createdAt: {
        type: Date,
        default: Date.now
    },
    updatedAt: {
        type: Date,
        default: Date.now
    }
});

// Update the 'updatedAt' field on save
conversationSchema.pre('save', function(next) {
    this.updatedAt = Date.now();
    next();
});

const Conversation = mongoose.model('Conversation', conversationSchema);

module.exports = Conversation;