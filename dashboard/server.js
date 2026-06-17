const express = require('express');
const cors = require('cors');
const path = require('path');

const app = express();
const PORT = 3000;

app.use(cors());
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/config', (req, res) => {
  res.json({
    storageHttpUrl: 'http://localhost:3003',
    storageWsUrl: 'ws://localhost:3004',
    ingestionHttpUrl: 'http://localhost:3001',
    ingestionWsUrl: 'ws://localhost:3002',
  });
});

app.listen(PORT, () => {
  console.log(`[Dashboard] Server started on http://localhost:${PORT}`);
});
