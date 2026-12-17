import express from 'express';
import {
    loginUser,
    registerUser,
    getProfile,
    updateProfile,
    logoutUser,
    deleteMe,
    verifyEmail,
    resendVerification,
    forgotPassword,
    resetPassword,
    bookAppointment,
    listAppointment,
    cancelAppointment,
    paymentRazorpay,
    verifyRazorpay,
    paymentStripe,
    verifyStripe
} from '../controllers/userController.js';
import upload from '../middleware/multer.js';
import authUser from '../middleware/authUser.js';
const userRouter = express.Router();

userRouter.post("/register", registerUser)
userRouter.post("/login", loginUser)
userRouter.post("/logout", logoutUser)
userRouter.post("/verify-email", authUser, verifyEmail)
userRouter.post("/resend-verification", authUser, resendVerification)
userRouter.post("/forgot-password", forgotPassword)
userRouter.post("/reset-password", resetPassword)

userRouter.get("/get-profile", authUser, getProfile)
userRouter.get("/me", authUser, getProfile)
userRouter.post("/me", authUser, getProfile)
userRouter.delete("/me", authUser, deleteMe)
userRouter.post("/update-profile", upload.single('image'), authUser, updateProfile)
userRouter.post("/book-appointment", authUser, bookAppointment)
userRouter.get("/appointments", authUser, listAppointment)
userRouter.post("/cancel-appointment", authUser, cancelAppointment)
userRouter.post("/payment-razorpay", authUser, paymentRazorpay)
userRouter.post("/verifyRazorpay", authUser, verifyRazorpay)
userRouter.post("/payment-stripe", authUser, paymentStripe)
userRouter.post("/verifyStripe", authUser, verifyStripe)

export default userRouter;