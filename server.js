import express from "express"
import cors from 'cors'
import 'dotenv/config'
import { connectDB, checkDatabaseHealth } from "./config/database.js"
import connectCloudinary from "./config/cloudinary.js"
import userRouter from "./routes/userRoute.js"
import doctorRouter from "./routes/doctorRoute.js"
import adminRouter from "./routes/adminRoute.js"
import aiRouter from "./routes/aiRoute.js"
import familyRouter from "./routes/familyRoute.js"
import reminderRouter from "./routes/reminderRoute.js"
import subscriptionRouter from "./routes/subscriptionRoute.js"
import mapRouter from "./routes/mapRoute.js"
import v1Router from "./routes/v1Router.js"
import { securityGuard } from "./middleware/securityMiddleware.js"
import authUser from "./middleware/authUser.js"
import upload from "./middleware/multer.js"
import {
  getHealthData,
  upsertHealthData,
  syncHealthData,
  deleteHealthData
} from "./controllers/userController.js"
import { getNearbyCompat } from "./controllers/mapController.js"
import { getScanHealth, handleScanCompat } from "./controllers/scannerController.js"

// app config
const app = express()
const port = process.env.PORT || 4000

// Connect to database (auto-migrates & seeds when AUTO_MIGRATE_AND_SEED=true)
await connectDB()
connectCloudinary()

// Security & Parsing Middlewares
app.use(express.json())
app.use(securityGuard)

app.use(cors({
  origin: function (origin, callback) {
    const extraOrigins = (process.env.CORS_ORIGINS || process.env.FRONTEND_URL || '')
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);
    const allowed = [
      'http://localhost:3000',
      'http://localhost:3001',
      'http://localhost:5173',
      'http://localhost:5174',
      'http://localhost:5175',
      'http://localhost:5176',
      'http://localhost:5177',
      'http://localhost:5178',
      'http://localhost:5179',
      'http://localhost:5180',
      'https://youraidoctor.vercel.app',
      'https://youraidoctor-bk7o.vercel.app',
      'https://adminprescriptodr.vercel.app',
      'https://prescriptoapp-wheat.vercel.app',
      'https://ai-doctor.cloud.run',
      ...extraOrigins,
    ];
    if (
      !origin ||
      allowed.includes(origin) ||
      origin.endsWith('.vercel.app') ||
      origin.endsWith('.run.app') ||
      origin.endsWith('.cloud.run') ||
      origin.endsWith('.appspot.com')
    ) {
      callback(null, true);
    } else {
      callback(new Error('Not allowed by CORS'));
    }
  },
  credentials: true
}))

// Versioned & Unversioned API endpoints (Full Backward Compatibility)
app.use("/api/v1", v1Router)
app.use("/api/map", mapRouter)
app.use("/api/user", userRouter)
app.use("/api/auth", userRouter)
app.use("/api/admin", adminRouter)
app.use("/api/doctor", doctorRouter)
app.use("/api/ai", aiRouter)
app.post("/api/chat", (req, res, next) => {
    req.url = '/chat';
    aiRouter(req, res, next);
});
app.use("/api/family", familyRouter)
app.use("/api/reminder", reminderRouter)
app.use("/api/subscription", subscriptionRouter)

// Compatibility endpoints for web /api/proxy/*
app.get("/api/geo", (req, res) => {
  const countryHeader = req.headers['x-vercel-ip-country'] || req.headers['cf-ipcountry'] || '';
  const country = /^[A-Za-z]{2}$/.test(String(countryHeader).trim())
    ? String(countryHeader).trim().toUpperCase()
    : 'IN';
  const emergencyByCountry = { US: '911', CA: '911', GB: '999', UK: '999', AU: '000', IN: '112' };
  const langByCountry = { IN: 'en', US: 'en', GB: 'en', ES: 'es', MX: 'es', FR: 'fr', DE: 'de', BR: 'pt', IT: 'it' };
  res.json({
    country,
    language: langByCountry[country] || 'en',
    emergencyNumber: emergencyByCountry[country] || '112',
    source: countryHeader ? 'header' : 'default'
  });
});

app.get("/api/health-data", authUser, getHealthData);
app.post("/api/health-data", authUser, upsertHealthData);
app.post("/api/health-data/sync", authUser, syncHealthData);
app.delete("/api/health-data", authUser, deleteHealthData);

app.get("/api/nearby", getNearbyCompat);
app.post("/api/nearby", getNearbyCompat);

app.get("/api/db-health", async (req, res) => {
  const db = await checkDatabaseHealth();
  res.status(db.sqlConnected ? 200 : 503).json({
    success: db.sqlConnected,
    timestamp: new Date().toISOString(),
    ...db,
  });
});

app.get("/api/scan", getScanHealth);
app.post("/api/scan", upload.single('image'), handleScanCompat);

app.get("/", (req, res) => {
  res.json({ message: "YourAiDoctor Enterprise API Working", version: "1.0.0" })
});

if (!process.env.VERCEL && !process.env.NETLIFY) {
  app.listen(port, '0.0.0.0', () => console.log(`Server started on PORT:${port}`))
}

export default app
