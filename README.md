Website Tester (Next.js 16)

npm install
npm run dev      -> http://localhost:3000

Production: npm run build && npm start
Optional: put PSI_KEY=your_key in .env.local
Behind a proxy set TRUST_PROXY=1 (otherwise the hourly limit is shared by all visitors).
