const mongoose = require('mongoose');

const quizAttemptSchema = new mongoose.Schema({
    userId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        required: true,
        index: true
    },
    conversationId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Conversation',
        required: true,
    },
    question: {
        type: String,
        required: true,
        trim: true
    },
    options: {
        type: [String],
        required: true
    },
    correctAnswer: {
        type: String,
        required: true,
        // We store this on the backend only, never sent to the client during the quiz
    },
    userAnswer: {
        type: String,
        default: null // Will be populated when the user answers
    },
    isCorrect: {
        type: Boolean,
        default: null // Will be true/false after answering
    },
    askedAt: {
        type: Date,
        default: Date.now
    }
});

const QuizAttempt = mongoose.model('QuizAttempt', quizAttemptSchema);

module.exports = QuizAttempt;