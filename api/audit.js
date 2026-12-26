const audit = require('../lib/audit');

module.exports = async (req, res) => {
  let out;
  try { out = await audit(String(req.query.url || '').trim()); }
  catch { out = { error: 'Could not open the website. Check the URL and try again.' }; }
  res.status(200).json(out);
};
