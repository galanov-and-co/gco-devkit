module.exports = function load() {
  return require('fs').readFileSync('crontab', 'utf8');
};
