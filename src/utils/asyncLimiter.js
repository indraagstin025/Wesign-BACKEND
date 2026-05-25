export function createAsyncLimiter(concurrency = 1) {
  const safeConcurrency = Math.max(1, Number(concurrency) || 1);
  let activeCount = 0;
  const queue = [];

  const runNext = () => {
    if (activeCount >= safeConcurrency || queue.length === 0) return;

    const { task, resolve, reject } = queue.shift();
    activeCount += 1;

    Promise.resolve()
      .then(task)
      .then(resolve, reject)
      .finally(() => {
        activeCount -= 1;
        runNext();
      });
  };

  return (task) =>
    new Promise((resolve, reject) => {
      queue.push({ task, resolve, reject });
      runNext();
    });
}
