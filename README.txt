Website Tester (Node.js 18+)

Local: node server.js  ->  http://localhost:3000

Public server: HOST=0.0.0.0 PSI_KEY=your_key node server.js
Behind a reverse proxy also set TRUST_PROXY=1
Use HTTPS. Needs a long-running Node server (not a serverless function).
Limits: 5 checks per hour per IP, 3 at once, 100 pages.
