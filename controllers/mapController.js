import { mapIntelligenceEngine } from '../services/ai/MapIntelligenceEngine.js';

/**
 * Controller: Search Nearby Medical Facilities
 */
export const getNearbyFacilities = async (req, res) => {
    try {
        const { lat, lng, category = 'hospitals', radiusKm = 5, specialty, symptom } = req.query.lat ? req.query : req.body;

        const result = await mapIntelligenceEngine.searchNearbyFacilities({
            lat: parseFloat(lat || 19.0760),
            lng: parseFloat(lng || 72.8777),
            category,
            radiusKm: parseFloat(radiusKm || 5),
            specialty,
            symptom
        });

        res.json({
            success: true,
            ...result
        });
    } catch (error) {
        console.error("Map Controller Nearby Error:", error);
        res.json({ success: false, message: error.message });
    }
};

/**
 * Controller: Get Route Guidance & Turn-by-Turn Steps
 */
export const getRouteGuidance = async (req, res) => {
    try {
        const { origin, destination, mode = 'driving' } = req.body;

        if (!origin || !destination) {
            return res.json({ success: false, message: "Origin and destination coordinates are required" });
        }

        const routeData = await mapIntelligenceEngine.getRouteGuidance({ origin, destination, mode });

        res.json({
            success: true,
            route: routeData
        });
    } catch (error) {
        console.error("Map Controller Route Error:", error);
        res.json({ success: false, message: error.message });
    }
};

/**
 * Controller: Search Nearby Medical Facilities (web NearbyView compatible: POST /api/nearby)
 */
export const getNearbyCompat = async (req, res) => {
    try {
        const src = (req.body && Object.keys(req.body).length > 0) ? req.body : req.query;
        const lat = parseFloat(src.lat || 19.0760);
        const lng = parseFloat(src.lon || src.lng || 72.8777);
        const radiusKm = Math.max(1, parseFloat(src.radius_m || 5000) / 1000);
        const entityType = src.entity_type || 'all';
        const limit = parseInt(src.limit || 20, 10);

        const categories = entityType === 'pharmacy'
            ? ['pharmacies']
            : entityType === 'doctor'
                ? ['clinics', 'hospitals']
                : ['hospitals', 'pharmacies', 'clinics'];

        const allPlaces = [];
        for (const cat of categories) {
            const out = await mapIntelligenceEngine.searchNearbyFacilities({
                lat,
                lng,
                category: cat,
                radiusKm
            });
            for (const p of (out.places || [])) {
                allPlaces.push({ ...p, _cat: cat });
            }
        }

        allPlaces.sort((a, b) => (a.distanceKm ?? 99) - (b.distanceKm ?? 99));

        const results = allPlaces.slice(0, limit).map((p, idx) => {
            const distMeters = Math.round((p.distanceKm ?? 0.5) * 1000);
            const pLat = p.lat ?? lat;
            const pLng = p.lng ?? lng;
            return {
                id: String(p.id || `nearby-${idx}`),
                name: p.name || 'Medical Facility',
                category: p._cat === 'pharmacies' ? 'pharmacy' : 'clinic',
                phone: p.phone || null,
                opening_hours: p.openNow ? 'Open 24/7' : null,
                address: p.address || null,
                lat: pLat,
                lon: pLng,
                distance_m: distMeters,
                eta_walk_min: Math.max(1, Math.round(distMeters / 80)),
                eta_drive_min: p.estimatedTimeMin || Math.max(1, Math.round((p.distanceKm ?? 1) * 3)),
                directions_url: `https://www.google.com/maps/dir/?api=1&destination=${pLat},${pLng}`,
                maps: `https://www.openstreetmap.org/?mlat=${pLat}&mlon=${pLng}#map=16/${pLat}/${pLng}`
            };
        });

        res.json({ success: true, results });
    } catch (error) {
        console.error("Map Controller Nearby Compat Error:", error);
        res.status(500).json({ success: false, error: error.message, results: [] });
    }
};

/**
 * Controller: Get Emergency Auto Facility & Direct Route
 */
export const getEmergencyAutoFacility = async (req, res) => {
    try {
        const { lat, lng, symptom = 'acute emergency' } = req.body;

        const emergencyData = await mapIntelligenceEngine.getEmergencyAutoFacility({
            lat: parseFloat(lat || 19.0760),
            lng: parseFloat(lng || 72.8777),
            symptom
        });

        res.json({
            success: true,
            ...emergencyData
        });
    } catch (error) {
        console.error("Map Controller Emergency Error:", error);
        res.json({ success: false, message: error.message });
    }
};
