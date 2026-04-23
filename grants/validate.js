const fs = require('fs');
try {
  const content = fs.readFileSync('ms-foundations.js', 'utf8');
  eval(content);
  console.log('ms-foundations.js is valid');
} catch (e) {
  console.error('Syntax Error in ms-foundations.js:', e.message);
  process.exit(1);
}

try {
  const content = fs.readFileSync('app.js', 'utf8');
  // Mock DOM and globals
  global.document = { addEventListener: () => {} };
  global.window = {};
  global.localStorage = { getItem: () => '[]', setItem: () => {} };
  global.MS_FOUNDATIONS = [];
  global.GRANT_OPPORTUNITIES = [];
  eval(content);
  console.log('app.js is valid');
} catch (e) {
  console.error('Syntax Error in app.js:', e.message);
  process.exit(1);
}
