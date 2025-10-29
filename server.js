// backend/server.js

// Load environment variables from .env file
require('dotenv').config();

const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors'); 
const bcrypt = require('bcryptjs'); 
const jwt = require('jsonwebtoken');
const nodemailer = require('nodemailer');
const { GoogleGenerativeAI } = require("@google/generative-ai");

// --- Configuration ---
const app = express();
const port = process.env.PORT || 5000;
const uri = process.env.MONGODB_URI;
const JWT_SECRET = process.env.JWT_SECRET; // Ensure this is set in .env

// Nodemailer Config
const GMAIL_USER = process.env.GMAIL_USER;
const GMAIL_PASS = process.env.GMAIL_PASS; 

// --- NEW: Gemini API Configuration ---
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;

// Import DB connection utility
const connectDB = require('./db');

// --- Middlewares ---
app.use(cors());
app.use(express.json());


// --- NEW: Initialize Google Gemini ---
let genAI;
let generativeModel;
if (GEMINI_API_KEY) {
    genAI = new GoogleGenerativeAI(GEMINI_API_KEY);

    // Try the newest stable model first (2025: gemini-2.0-flash), fallback to gemini-1.5-flash
    async function initModel() {
        try {
            generativeModel = genAI.getGenerativeModel({ model: "gemini-2.0-flash" });
            // Test model availability
            await generativeModel.generateContent("ping");
            console.log("✅ Google Gemini AI initialized with gemini-2.0-flash.");
        } catch (err) {
            console.warn("⚠️ gemini-2.0-flash not found/available. Trying gemini-1.5-flash...");
            try {
                generativeModel = genAI.getGenerativeModel({ model: "gemini-1.5-flash" });
                await generativeModel.generateContent("ping");
                console.log("✅ Google Gemini AI initialized with gemini-1.5-flash.");
            } catch (inner) {
                console.error("❌ No available Gemini model found for your API key. Please run a listModels() script.");
                generativeModel = null;
            }
        }
    }
    initModel();
} else {
    console.warn("⚠️ GEMINI_API_KEY missing from .env. AI tutoring functionality is disabled.");
}


// =======================================================
// 0. NODEMAILER SETUP
// =======================================================

let transporter;
if (GMAIL_USER && GMAIL_PASS) {
    transporter = nodemailer.createTransport({
        service: 'gmail',
        auth: {
            user: GMAIL_USER, 
            pass: GMAIL_PASS, 
        },
    });
} else {
    console.warn("⚠️ Nodemailer credentials missing. Email sending functionality is disabled.");
}


// =======================================================
// 1. MODEL DEFINITION (UPDATED)
// =======================================================

const userSchema = new mongoose.Schema({
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true },
    password: { type: String, required: true, select: false },
    isVerified: { type: Boolean, default: false },
    // --- Student Profile Fields ---
    age: { type: Number, min: 5, max: 100, default: null },
    current_education: { type: String, trim: true, default: null },
    course_enrolled: { type: String, trim: true, default: null },
    knowledge_level: { type: String, enum: ['Beginner', 'Intermediate', 'Expert', null], default: null },
    // --- OTP fields ---
    otp: String,
    otpExpires: Date,
    otpPurpose: { type: String, enum: ['signup', 'password_reset'], default: 'signup' },
    resetToken: String,
    createdAt: { type: Date, default: Date.now, index: { expires: '6m', partialFilterExpression: { isVerified: false, otpPurpose: 'signup' } } }
});

userSchema.pre('save', async function (next) { if (this.isModified('password')) { this.password = await bcrypt.hash(this.password, 10); } next(); });
const User = mongoose.model('User', userSchema);

// --- NEW: Import the Conversation Model ---
const Conversation = require('./models/Conversation');
const QuizAttempt = require('./models/QuizAttempt'); 

// =======================================================
// 2. MIDDLEWARE (Authentication)
// =======================================================



    // Check for token in headers (Bearer token)
const protect = (req, res, next) => {
    let token;
    if (req.headers.authorization && req.headers.authorization.startsWith('Bearer')) {
        try {
            token = req.headers.authorization.split(' ')[1];
            const decoded = jwt.verify(token, JWT_SECRET);
            req.userId = decoded.id;
            next();
        } catch (error) {
            console.error('Token verification error:', error.message);
            return res.status(401).json({ message: 'Not authorized, token failed or expired.' });
        }
    }
    if (!token) {
        return res.status(401).json({ message: 'Not authorized, no token.' });
    }
};
// =======================================================
// 3. UTILITY FUNCTIONS (OTP Generation/Email)
// =======================================================

const generateOTP = () => {
    return Math.floor(100000 + Math.random() * 900000).toString();
};

/**
 * Sends the OTP email using Nodemailer.
 * @param {string} email Receiver's email address.
 * @param {string} otp The 6-digit verification code.
 * @param {string} purpose 'signup' or 'password_reset'
 */
const sendOTP = async (email, otp, purpose) => {
    if (!transporter) {
        throw new Error("Email sending failed: Transporter not configured.");
    }
    
    const subject = purpose === 'password_reset' 
        ? 'Password Reset Verification Code' 
        : 'Account Verification Code';
    
    try {
        await transporter.sendMail({
            from: GMAIL_USER,
            to: email,
            subject: `Task Manager - ${subject}`,
            html: `
                <div style="font-family: Arial, sans-serif; padding: 20px;">
                    <h2>${subject}</h2>
                    <p>Please use the following code to complete your request:</p>
                    <div style="font-size: 24px; font-weight: bold; color: #3498db; margin: 15px 0; padding: 10px; border: 1px solid #ccc; display: inline-block;">
                        ${otp}
                    </div>
                    <p>This code is valid for 5 minutes.</p>
                </div>
            `,
        });
        console.log(`[EMAIL] OTP sent successfully to ${email} for ${purpose}.`);
    } catch (error) {
        console.error(`[EMAIL ERROR] Failed to send OTP email to ${email}:`, error); 
        throw new Error("Email sending failed due to configuration or network issue.");
    }
};



// --- NEW: DURATION FORMATTING UTILITY ---
/**
 * Converts milliseconds into a human-readable string.
 * @param {number} millis The duration in milliseconds.
 * @returns {string} A formatted string like "X days, Y hours, Z minutes".
 */
const formatDuration = (millis) => {
    if (millis < 60000) return "Less than a minute";
    
    let days = Math.floor(millis / (1000 * 60 * 60 * 24));
    millis %= (1000 * 60 * 60 * 24);
    let hours = Math.floor(millis / (1000 * 60 * 60));
    millis %= (1000 * 60 * 60);
    let minutes = Math.floor(millis / (1000 * 60));

    let parts = [];
    if (days > 0) parts.push(`${days} day${days > 1 ? 's' : ''}`);
    if (hours > 0) parts.push(`${hours} hour${hours > 1 ? 's' : ''}`);
    if (minutes > 0) parts.push(`${minutes} minute${minutes > 1 ? 's' : ''}`);
    
    return parts.join(', ');
};




// =======================================================
// 4. HANDLERS (Controllers)
// =======================================================

// A. Signup Handler
const signupHandler = async (req, res) => {
    const { name, email, password } = req.body;

    try {
        let user = await User.findOne({ email });

        if (user && user.isVerified) {
            return res.status(400).json({ message: 'User already exists and is verified.' });
        }
        
        const otp = generateOTP();
        const otpExpires = Date.now() + (5 * 60 * 1000); // 5 minutes validity

        if (user) {
            // Update existing unverified user
            user.name = name;
            user.password = password; 
            user.otp = otp;
            user.otpExpires = otpExpires;
            user.isVerified = false; 
            user.otpPurpose = 'signup'; 
        } else {
            // Create new temporary user
            user = new User({ name, email, password, otp, otpExpires, otpPurpose: 'signup' });
        }
        
        await user.save();
        
        await sendOTP(email, otp, 'signup'); 

        res.status(201).json({ 
            message: 'User registered. Please check your email for the verification OTP.',
        });

    } catch (error) {
        console.error('Signup error:', error);
        // Clean up unverified user if save succeeded but email failed
        if (error.message && error.message.includes("Email sending failed")) {
             await User.deleteOne({ email, isVerified: false });
        }
        res.status(500).json({ message: 'Server error during registration.' });
    }
};

// B. OTP Verification Handler (for Signup)
const verifyOtpHandler = async (req, res) => {
    const { email, otp } = req.body;

    try {
        const user = await User.findOne({ email });

        if (!user || user.otpPurpose !== 'signup') {
            return res.status(404).json({ message: 'User not found or verification flow is incorrect.' });
        }

        if (user.isVerified) {
            return res.status(200).json({ message: 'Account is already verified.' });
        }

        if (user.otpExpires < Date.now()) {
            return res.status(400).json({ message: 'OTP expired. Please sign up again.' });
        }

        if (user.otp !== otp) {
            return res.status(400).json({ message: 'Invalid OTP.' });
        }

        // SUCCESS: Finalize user profile
        user.isVerified = true;
        user.otp = undefined;
        user.otpExpires = undefined;
        user.otpPurpose = undefined;
        await user.save();

        res.status(200).json({ 
            message: 'OTP verified successfully. User profile created!'
        });

    } catch (error) {
        console.error('Verification error:', error);
        res.status(500).json({ message: 'Server error during OTP verification.' });
    }
};


// C. Signin Handler
const signinHandler = async (req, res) => {
    const { email, password } = req.body;

    try {
        const user = await User.findOne({ email }).select('+password');

        if (!user) {
            return res.status(401).json({ message: 'Invalid credentials.' });
        }

        if (!user.isVerified) {
            return res.status(401).json({ message: 'Account is not verified.' });
        }

        const isMatch = await bcrypt.compare(password, user.password);
        if (!isMatch) {
            return res.status(401).json({ message: 'Invalid credentials.' });
        }

        // Generate JWT
        const token = jwt.sign(
            { id: user._id, email: user.email }, 
            JWT_SECRET, 
            { expiresIn: '1d' }
        );

        res.status(200).json({
            token,
            user: {
                id: user._id,
                name: user.name,
                email: user.email
            },
            message: 'Login successful.'
        });

    } catch (error) {
        console.error('Signin error:', error);
        res.status(500).json({ message: 'Server error during signin.' });
    }
};

// D. Forgot Password Handler (Initiates Reset)
const forgotPasswordHandler = async (req, res) => {
    const { email } = req.body;

    try {
        const user = await User.findOne({ email });

        if (!user || !user.isVerified) {
            // Send generic response even if user not found/verified for security
            return res.status(200).json({ message: 'If an account exists, a password reset link has been sent to your email.' });
        }

        const otp = generateOTP();
        const otpExpires = Date.now() + (5 * 60 * 1000); // 5 minutes validity

        user.otp = otp;
        user.otpExpires = otpExpires;
        user.otpPurpose = 'password_reset';
        user.resetToken = undefined; // Clear any old reset tokens
        
        await user.save();

        await sendOTP(email, otp, 'password_reset');

        res.status(200).json({
            message: 'Password reset OTP sent to your email.'
        });

    } catch (error) {
        console.error('Forgot password error:', error);
        res.status(500).json({ message: 'Server error during password reset request.' });
    }
};

// E. Verify Reset OTP Handler
const verifyResetOtpHandler = async (req, res) => {
    const { email, otp } = req.body;

    try {
        const user = await User.findOne({ email });

        if (!user || user.otpPurpose !== 'password_reset') {
            return res.status(400).json({ message: 'Invalid email or reset request not initiated.' });
        }

        if (user.otpExpires < Date.now()) {
            return res.status(400).json({ message: 'OTP expired. Please restart the password reset process.' });
        }

        if (user.otp !== otp) {
            return res.status(400).json({ message: 'Invalid OTP.' });
        }

        // OTP is correct. Generate a temporary, time-limited token to authorize the password change
        const resetToken = jwt.sign({ id: user._id }, JWT_SECRET, { expiresIn: '10m' });

        // Save the token to the user record
        user.resetToken = resetToken;
        user.otp = undefined;
        user.otpExpires = undefined;
        user.otpPurpose = undefined;
        await user.save();

        res.status(200).json({
            message: 'OTP verified. Use the provided token to reset your password.',
            resetToken: resetToken 
        });

    } catch (error) {
        console.error('Verify reset OTP error:', error);
        res.status(500).json({ message: 'Server error during OTP verification.' });
    }
};

// F. Reset Password Handler
const resetPasswordHandler = async (req, res) => {
    const { email, newPassword, resetToken } = req.body;

    try {
        const user = await User.findOne({ email }).select('+password');

        if (!user) {
            return res.status(404).json({ message: 'User not found.' });
        }
        
        // 1. Validate the reset token against the one stored on the user record
        if (!user.resetToken || user.resetToken !== resetToken) {
            return res.status(401).json({ message: 'Invalid or expired reset authorization token.' });
        }
        
        // 2. Verify the JWT itself (in case it expired after being saved)
        jwt.verify(resetToken, JWT_SECRET, (err, decoded) => {
            if (err) {
                // If token is expired, clear it from the DB
                user.resetToken = undefined;
                user.save();
                return res.status(401).json({ message: 'Reset authorization token has expired. Please restart the forgot password process.' });
            }
        });

        // 3. Reset the password and clear the token
        user.password = newPassword; // Pre-save hook handles hashing
        user.resetToken = undefined;
        
        await user.save();

        res.status(200).json({ message: 'Password has been successfully reset. You can now sign in.' });

    } catch (error) {
        console.error('Reset password error:', error);
        res.status(500).json({ message: 'Server error during password reset.' });
    }
};

// G. Update Profile Handler
const updateProfileHandler = async (req, res) => {
    // req.userId is set by the 'protect' middleware
    const userId = req.userId;
    const { name, age, current_education, course_enrolled, knowledge_level } = req.body;

    // Optional: Basic input validation
    if (age !== undefined && (age < 5 || age > 100)) {
        return res.status(400).json({ message: 'Age must be between 5 and 100.' });
    }
    
    // Ensure knowledge_level matches enum if provided
    const validLevels = ['Beginner', 'Intermediate', 'Expert', null, undefined];
    if (knowledge_level !== undefined && !validLevels.includes(knowledge_level)) {
        return res.status(400).json({ message: 'Invalid value for knowledge_level.' });
    }

    try {
        // Fetch user without the password field
        const user = await User.findById(userId).select('-password'); 

        if (!user) {
            return res.status(404).json({ message: 'User not found.' });
        }

        // Apply updates
        if (name !== undefined) user.name = name; // Name can be updated too
        if (age !== undefined) user.age = age;
        if (current_education !== undefined) user.current_education = current_education;
        if (course_enrolled !== undefined) user.course_enrolled = course_enrolled;
        if (knowledge_level !== undefined) user.knowledge_level = knowledge_level;

        await user.save();

        // Return updated user profile data
        res.status(200).json({
            message: 'Student profile updated successfully.',
            user: user
        });

    } catch (error) {
        console.error('Update profile error:', error);
        res.status(500).json({ message: 'Server error during profile update.' });
    }
};

// H. Get Profile Handler
const getProfileHandler = async (req, res) => {
    const userId = req.userId;

    try {
        const user = await User.findById(userId).select('-password -otp -otpExpires -otpPurpose -resetToken');
        
        if (!user) {
            return res.status(404).json({ message: 'User not found.' });
        }
        
        res.status(200).json(user);

    } catch (error) {
        console.error('Get profile error:', error);
        res.status(500).json({ message: 'Server error fetching profile.' });
    }
};


// --- NEW: CHAT HANDLER (The Prompt Engineering Module) ---
const chatHandler = async (req, res) => {
    if (!generativeModel) {
        return res.status(503).json({ message: "AI service is currently unavailable." });
    }

    const userId = req.userId;
    const { message } = req.body;

    if (!message || typeof message !== 'string' || message.trim() === '') {
        return res.status(400).json({ message: "A non-empty message is required." });
    }

    try {
        const user = await User.findById(userId).select('-password');
        if (!user) {
            return res.status(404).json({ message: "User not found." });
        }

        let conversation = await Conversation.findOne({ userId });
        if (!conversation) {
            conversation = new Conversation({ userId, messages: [] });
        }

        // --- NEW PROMPT ENGINEERING ---
        const prompt = `
You are a friendly, expert AI Tutor. Your student's name is ${user.name || 'there'}.
- Student's Age: ${user.age || 'Not provided'}.
- Current Education Level: ${user.current_education || 'Not provided'}.
- Subject/Course: ${user.course_enrolled || 'General topics'}.
- Stated Knowledge Level: ${user.knowledge_level || 'Beginner'}.

Your primary goal is to provide personalized, educational, and encouraging responses.
- Tailor your explanations to be age-appropriate and match the student's knowledge level.
- Use simple language, analogies, and real-world examples.
- Maintain a positive and supportive tone.
- **IMPORTANT**: After providing a thorough explanation, you MUST generate one short, relevant multiple-choice quiz question with 3 to 4 options to test understanding. You must format this quiz question as a JSON object enclosed in triple backticks. Do not provide the answer in your main text explanation.

Example of the required final output format:
[Your friendly and detailed explanation goes here...]
\`\`\`json
{
  "question": "What is the capital of France?",
  "options": ["Berlin", "Madrid", "Paris", "Rome"],
  "correctAnswer": "Paris"
}
\`\`\`

Student's Message: ${message}
`;

        const result = await generativeModel.generateContent(prompt);
        const aiResponseText = await result.response.text();

        // --- NEW: PARSE THE RESPONSE ---
        let explanation = aiResponseText;
        let quizData = null;

        const jsonRegex = /```json\n([\s\S]*?)\n```/;
        const match = aiResponseText.match(jsonRegex);

        if (match && match[1]) {
            explanation = aiResponseText.replace(jsonRegex, '').trim(); // Get the text part
            try {
                quizData = JSON.parse(match[1]);
            } catch (e) {
                console.error("Failed to parse JSON from AI response:", e);
                // Continue without a quiz if parsing fails
            }
        }
        
        // Save user & AI message to conversation history
        conversation.messages.push({ role: 'user', parts: [{ text: message }] });
        conversation.messages.push({ role: 'model', parts: [{ text: explanation }] }); // Save only the explanation part
        await conversation.save();

        let quizForFrontend = null;
        if (quizData && quizData.question && quizData.options && quizData.correctAnswer) {
             // Save the full quiz to the database
            const newQuiz = new QuizAttempt({
                userId: userId,
                conversationId: conversation._id,
                question: quizData.question,
                options: quizData.options,
                correctAnswer: quizData.correctAnswer
            });
            await newQuiz.save();

            // Prepare quiz data for the frontend (WITHOUT the correct answer)
            quizForFrontend = {
                id: newQuiz._id,
                question: newQuiz.question,
                options: newQuiz.options
            };
        }

        // Respond with both the explanation and the quiz
        res.status(200).json({ reply: explanation, quiz: quizForFrontend });

    } catch (error) {
        console.error("Chat handler error:", error);
        res.status(500).json({ message: "An error occurred while communicating with the AI tutor." });
    }
};

// --- NEW: SUBMIT QUIZ ANSWER HANDLER ---
const submitAnswerHandler = async (req, res) => {
    const userId = req.userId;
    const { quizId, answer } = req.body;

    if (!quizId || !answer) {
        return res.status(400).json({ message: "Quiz ID and answer are required." });
    }

    try {
        const quizAttempt = await QuizAttempt.findOne({ _id: quizId, userId: userId });

        if (!quizAttempt) {
            return res.status(404).json({ message: "Quiz not found or you are not authorized to answer it." });
        }

        if (quizAttempt.userAnswer) {
            return res.status(400).json({ message: "You have already answered this quiz." });
        }
        
        // Check the answer and update the record
        const isCorrect = quizAttempt.correctAnswer === answer;
        quizAttempt.userAnswer = answer;
        quizAttempt.isCorrect = isCorrect;
        await quizAttempt.save();
        
        // Provide feedback
        const feedback = isCorrect 
            ? "Correct! Great job!" 
            : `Not quite. The correct answer was "${quizAttempt.correctAnswer}". Keep trying!`;
        
        res.status(200).json({
            isCorrect: isCorrect,
            correctAnswer: quizAttempt.correctAnswer, // Send correct answer now for learning
            feedback: feedback
        });

    } catch (error) {
        console.error("Submit answer error:", error);
        res.status(500).json({ message: "Server error while submitting answer." });
    }
};


// --- J. GET CHAT HISTORY HANDLER --- (Remains the same)
const getChatHistoryHandler = async (req, res) => {
    const userId = req.userId;

    try {
        const conversation = await Conversation.findOne({ userId });

        if (!conversation) {
            return res.status(200).json([]);
        }

        res.status(200).json(conversation.messages);

    } catch (error) {
        console.error("Get chat history error:", error);
        res.status(500).json({ message: "Failed to fetch chat history." });
    }
};

// --- K. NEW: GET USER PROGRESS HANDLER ---
const getProgressHandler = async (req, res) => {
    // ... (This function remains unchanged)
    const userId = req.userId;
    try {
        const progress = await QuizAttempt.aggregate([
            { $match: { userId: new mongoose.Types.ObjectId(userId), isCorrect: { $ne: null } } },
            { $group: { _id: "$isCorrect", count: { $sum: 1 } } }
        ]);
        let stats = { total_answered: 0, correct_answers: 0, incorrect_answers: 0, accuracy: 0 };
        progress.forEach(group => {
            if (group._id === true) stats.correct_answers = group.count;
            else stats.incorrect_answers = group.count;
        });
        stats.total_answered = stats.correct_answers + stats.incorrect_answers;
        if (stats.total_answered > 0) {
            stats.accuracy = Math.round((stats.correct_answers / stats.total_answered) * 100);
        }
        res.status(200).json(stats);
    } catch (error) {
        console.error("Get progress error:", error);
        res.status(500).json({ message: "Failed to fetch user progress." });
    }
};


// --- K. NEW: COMPREHENSIVE DASHBOARD STATS HANDLER ---
const getDashboardStatsHandler = async (req, res) => {
    const userId = new mongoose.Types.ObjectId(req.userId);

    try {
        // --- 1. Calculate Quiz Statistics (Correct, Incorrect, Accuracy) ---
        const quizStatsData = await QuizAttempt.aggregate([
            { $match: { userId, isCorrect: { $ne: null } } },
            { $group: { _id: "$isCorrect", count: { $sum: 1 } } }
        ]);

        let quizStats = { total_answered: 0, correct_answers: 0, incorrect_answers: 0, accuracy: 0 };
        quizStatsData.forEach(group => {
            if (group._id === true) quizStats.correct_answers = group.count;
            else quizStats.incorrect_answers = group.count;
        });
        quizStats.total_answered = quizStats.correct_answers + quizStats.incorrect_answers;
        if (quizStats.total_answered > 0) {
            quizStats.accuracy = Math.round((quizStats.correct_answers / quizStats.total_answered) * 100);
        }

        // --- 2. Calculate Total Time Spent (Engagement Duration) ---
        const [firstQuiz, lastQuiz] = await Promise.all([
            QuizAttempt.findOne({ userId }).sort({ askedAt: 1 }),
            QuizAttempt.findOne({ userId }).sort({ askedAt: -1 })
        ]);

        let engagementDuration = "Not enough data";
        if (firstQuiz && lastQuiz && firstQuiz._id.toString() !== lastQuiz._id.toString()) {
            const durationMillis = lastQuiz.askedAt.getTime() - firstQuiz.askedAt.getTime();
            engagementDuration = formatDuration(durationMillis);
        } else if (firstQuiz) {
            engagementDuration = "Started learning!";
        }
        
        // --- 3. Calculate Learning Improvement ---
        const allAnsweredQuizzes = await QuizAttempt.find({ userId, isCorrect: { $ne: null } }).sort({ askedAt: 1 });
        
        let learningImprovement = {
            percentage_points: 0,
            status: "Not enough data",
            message: "Answer at least 10 quiz questions to see your learning improvement trend."
        };

        const MIN_QUIZZES_FOR_IMPROVEMENT = 10;
        if (allAnsweredQuizzes.length >= MIN_QUIZZES_FOR_IMPROVEMENT) {
            const midpoint = Math.ceil(allAnsweredQuizzes.length / 2);
            const firstHalf = allAnsweredQuizzes.slice(0, midpoint);
            const secondHalf = allAnsweredQuizzes.slice(midpoint);

            const firstHalfCorrect = firstHalf.filter(q => q.isCorrect).length;
            const secondHalfCorrect = secondHalf.filter(q => q.isCorrect).length;

            const firstHalfAccuracy = (firstHalfCorrect / firstHalf.length) * 100;
            const secondHalfAccuracy = (secondHalfCorrect / secondHalf.length) * 100;
            
            const improvement = Math.round(secondHalfAccuracy - firstHalfAccuracy);
            learningImprovement.percentage_points = improvement;
            
            if (improvement > 5) {
                learningImprovement.status = "Improving";
                learningImprovement.message = `Great progress! Your accuracy has improved by ${improvement} percentage points. Keep it up!`;
            } else if (improvement < -5) {
                learningImprovement.status = "Needs Review";
                learningImprovement.message = `Your accuracy has decreased by ${Math.abs(improvement)} points. It might be helpful to review some recent topics.`;
            } else {
                learningImprovement.status = "Steady";
                learningImprovement.message = "You're performing consistently. Solid work!";
            }
        }
        
        // --- 4. Assemble and Send Final Response ---
        res.status(200).json({
            quizStats,
            engagementDuration,
            learningImprovement
        });

    } catch (error) {
        console.error("Get dashboard stats error:", error);
        res.status(500).json({ message: "Failed to fetch dashboard statistics." });
    }
};

// --- L. NEW: GET ALL QUIZ ATTEMPTS HANDLER ---
const getMyQuizAttemptsHandler = async (req, res) => {
    const userId = req.userId;

    try {
        const attempts = await QuizAttempt.find({ userId, isCorrect: { $ne: null } })
            .sort({ askedAt: -1 }); // Sort by most recent first
        
        res.status(200).json(attempts);

    } catch (error) {
        console.error("Get my quiz attempts error:", error);
        res.status(500).json({ message: "Failed to fetch quiz history." });
    }
};



// =======================================================
// 5. ROUTES
// =======================================================

app.get('/', (req, res) => {
    res.json({ message: 'Task Manager API is running!' });
});

// Authentication Routes
app.post('/api/auth/signup', signupHandler);
app.post('/api/auth/verify-otp', verifyOtpHandler);
app.post('/api/auth/signin', signinHandler); 

// Password Reset Flow
app.post('/api/auth/forgot-password', forgotPasswordHandler);
app.post('/api/auth/verify-reset-otp', verifyResetOtpHandler);
app.post('/api/auth/reset-password', resetPasswordHandler);

// Student Profile Routes (Protected)
app.get('/api/profile', protect, getProfileHandler);
app.put('/api/profile', protect, updateProfileHandler); 
app.get('/api/profile/progress', protect, getProgressHandler); // Old progress route
app.get('/api/profile/dashboard-stats', protect, getDashboardStatsHandler); // <-- NEW COMPREHENSIVE ROUTE

// --- NEW: AI TUTOR CHAT ROUTES (PROTECTED) ---
app.post('/api/chat', protect, chatHandler);
app.get('/api/chat/history', protect, getChatHistoryHandler);
app.post('/api/chat/submit-answer', protect, submitAnswerHandler);


app.get('/api/quizzes/my-attempts', protect, getMyQuizAttemptsHandler);

// =======================================================
// 6. START SERVER
// =======================================================

connectDB(app, port, uri);