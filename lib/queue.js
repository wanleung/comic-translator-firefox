(function () {
  if (!globalThis.CT) globalThis.CT = {};
  const CT = globalThis.CT;

  // The background context can be torn down at any moment (MV3 idle unload),
  // so the queue lives in storage.session as a plain array and every
  // operation here is a pure function over it: never mutate the array the
  // caller just read, or the write-back races whoever wrote it.

  // A job already queued under `job.key` wins over the newcomer: two tabs on
  // the same book must not pay for the same page twice, and the queued copy
  // already carries the tab that asked first.
  function enqueue(pending, job) {
    for (let i = 0; i < pending.length; i += 1) {
      if (pending[i].key === job.key) return pending;
    }
    // `order` is the distance the content script measured from the viewport
    // top, so ascending order is viewport-first. Array#sort is stable, so
    // equal distances keep the order the tabs asked.
    return pending.concat([job]).sort(function (a, b) {
      return a.order - b.order;
    });
  }

  // Returns [nextJob|null, rest]; the caller persists `rest` before it starts
  // the request so a crash mid-translation still leaves the remaining jobs.
  function takeNext(pending) {
    if (pending.length === 0) return [null, []];
    return [pending[0], pending.slice(1)];
  }

  // A 235-page lazy-loading reader queues every image it scrolls past; jobs
  // for keys no longer in any reported viewport are dropped so the GPU is
  // only spent on pages the reader actually reaches.
  function dropUnseen(pending, visibleKeys) {
    const visible = new Set(visibleKeys);
    return pending.filter(function (job) {
      return visible.has(job.key);
    });
  }

  CT.enqueue = enqueue;
  CT.takeNext = takeNext;
  CT.dropUnseen = dropUnseen;
})();
