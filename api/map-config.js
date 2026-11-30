export default function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const token = process.env.SPEED_ARROW_MAPBOX_TOKEN;
  if (!token || !token.startsWith('pk.')) {
    return res.status(503).json({ error: 'La configuración central de mapas no está disponible.' });
  }

  return res.status(200).json({ mapboxToken: token });
}
