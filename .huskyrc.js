module.exports = {
  hooks: {
    'pre-commit': 'lint-staged',
    'pre-push': 'env -u GIT_DIR -u GIT_WORK_TREE npm run prepush',
  },
};
