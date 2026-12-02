const { body, validationResult } = require('express-validator');
const { PASSWORD_POLICY, PASSWORD_POLICY_MESSAGE, PASSWORD_MIN, PASSWORD_MAX } = require('../utils/passwordPolicy');

// Emails are only trimmed and lower-cased here. express-validator's
// normalizeEmail() also rewrote Gmail-style addresses (dots, +tags), which made
// sign-up, sign-in and Google sign-in disagree about the same mailbox; legacy
// rows stored that way are still found by utils/emailIdentity.
const emailField = (path) => body(path)
    .isString().withMessage('Please provide a valid email address')
    .bail()
    .trim()
    .notEmpty().withMessage('Email is required')
    .bail()
    .isLength({ max: 254 }).withMessage('Please provide a valid email address')
    .isEmail().withMessage('Please provide a valid email address')
    .bail()
    .toLowerCase();

const passwordField = (path, label = 'Password') => body(path)
    .isString().withMessage(`${label} is required`)
    .bail()
    .notEmpty().withMessage(`${label} is required`)
    .bail()
    .isLength({ min: PASSWORD_MIN, max: PASSWORD_MAX }).withMessage(`${label} must be ${PASSWORD_MIN} to ${PASSWORD_MAX} characters long`)
    .bail()
    .matches(PASSWORD_POLICY).withMessage(PASSWORD_POLICY_MESSAGE);

// Helper middleware to catch validation errors and format them
const validateRequest = (req, res, next) => {
    const errors = validationResult(req);

    if (!errors.isEmpty()) {
        const errorMessages = errors.array().map(err => err.msg);

        return res.status(400).json({
            success: false,
            errors: errorMessages
        });
    }

    next();
};

// REGISTRATION VALIDATION
const validateRegister = [

    body('account.firstName')
        .isString()
        .withMessage('First name is required')
        .bail()
        .trim()
        .notEmpty()
        .withMessage('First name is required')
        .isLength({ max: 80 })
        .withMessage('First name must be 80 characters or fewer'),

    body('account.lastName')
        .isString()
        .withMessage('Last name is required')
        .bail()
        .trim()
        .notEmpty()
        .withMessage('Last name is required')
        .isLength({ max: 80 })
        .withMessage('Last name must be 80 characters or fewer'),

    emailField('account.email'),

    passwordField('account.password', 'Password'),
    body('account.confirmPassword')
        .notEmpty()
        .withMessage('Confirm password is required')
        .custom((value, { req }) => {
        if (value !== req.body?.account?.password) {
            throw new Error('Passwords do not match');
        }
        return true;
    }),

    body('account.termsAgreed')
        .custom(value => value === true)
        .withMessage('You must accept the terms and conditions'),

    // Store details are collected by onboarding (PUT /api/v1/onboarding/store)
    // after the email is verified. Older clients may still send them here.
    body('storeSetup.brand_name')
        .optional({ values: 'falsy' })
        .trim()
        .isLength({ max: 120 })
        .withMessage('Brand name must be 120 characters or fewer'),

    body('storeSetup.storeUrl')
        .optional({ values: 'falsy' })
        .isURL()
        .withMessage('Please provide a valid store URL'),

    body('storeSetup.storeCategory')
        .optional({ values: 'falsy' })
        .trim()
        .isLength({ max: 80 }),

    body('storeSetup.country')
        .optional({ values: 'falsy' })
        .trim()
        .isLength({ max: 80 }),

    validateRequest
];

// LOGIN VALIDATION
const validateLogin = [

    emailField('account.email'),

    body('account.password')
        .isString().withMessage('Password is required')
        .bail()
        .notEmpty().withMessage('Password is required')
        .isLength({ max: 1024 }).withMessage('Invalid credentials'),

    validateRequest
];

// FORGOT PASSWORD (step 1 — send OTP)
const validateForgotPassword = [
    emailField('email'),
    validateRequest
];

// VERIFY FORGOT-PASSWORD OTP (step 2)
const validateVerifyForgotPasswordOtp = [
    emailField('email'),
    body('code')
        .isString()
        .withMessage('Verification code is required')
        .bail()
        .trim()
        .notEmpty()
        .withMessage('Verification code is required')
        .isLength({ min: 6, max: 6 })
        .withMessage('Verification code must be 6 digits')
        .matches(/^\d{6}$/)
        .withMessage('Verification code must contain exactly six digits'),
    validateRequest
];

// RESET PASSWORD (step 3)
const validateResetPassword = [
    body('reset_token')
        .isString()
        .withMessage('Reset token is required')
        .bail()
        .notEmpty()
        .withMessage('Reset token is required'),
    passwordField('password', 'Password'),
    validateRequest
];

// CHANGE PASSWORD (authenticated)
const validateChangePassword = [
    body('current_password')
        .isString()
        .withMessage('Current password is required')
        .bail()
        .notEmpty()
        .withMessage('Current password is required'),
    passwordField('new_password', 'New password'),
    validateRequest
];

module.exports = {
    validateRegister,
    validateLogin,
    validateForgotPassword,
    validateVerifyForgotPasswordOtp,
    validateResetPassword,
    validateChangePassword
};