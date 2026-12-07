import assert from "node:assert/strict";
import test from "node:test";
import { BoundedWorkQueue } from "./bounded-work-queue";

test("导入解析串行且队列有上限，任务失败后继续执行下一个", async () => {
  const queue = new BoundedWorkQueue(2);
  const order: number[] = [];
  let release!: () => void;
  const first = queue.run(async () => { order.push(1); await new Promise<void>((resolve) => { release = resolve; }); throw new Error("fixture"); });
  const rejected = assert.rejects(first, /fixture/);
  const second = queue.run(async () => { order.push(2); });
  const third = queue.run(async () => { order.push(3); });
  await assert.rejects(queue.run(async () => { order.push(4); }), (error: any) => error.getStatus() === 503);
  assert.deepEqual(order, [1]);
  release();
  await Promise.all([rejected, second, third]);
  assert.deepEqual(order, [1, 2, 3]);
  await queue.run(async () => order.push(5));
  assert.deepEqual(order, [1, 2, 3, 5]);
});

test("多并发队列按容量执行，失败释放名额，等待中的任务不会被新请求插队", async () => {
  const queue = new BoundedWorkQueue(1, 2);
  const started: number[] = [];
  let releaseFirst!: () => void;
  let releaseSecond!: () => void;
  const first = queue.run(async () => {
    started.push(1);
    await new Promise<void>((resolve) => { releaseFirst = resolve; });
    throw new Error("fixture");
  });
  const failure = assert.rejects(first, /fixture/);
  const second = queue.run(async () => {
    started.push(2);
    await new Promise<void>((resolve) => { releaseSecond = resolve; });
  });
  const third = queue.run(async () => { started.push(3); });
  assert.deepEqual(started, [1, 2]);
  await assert.rejects(queue.run(async () => started.push(4)), (error: any) => error.getStatus() === 503);
  releaseFirst();
  await failure;
  await third;
  assert.deepEqual(started, [1, 2, 3]);
  releaseSecond();
  await second;
  await queue.run(async () => started.push(5));
  assert.deepEqual(started, [1, 2, 3, 5]);
});

test("队列拒绝非法容量和并发数", () => {
  assert.throws(() => new BoundedWorkQueue(-1, 2));
  assert.throws(() => new BoundedWorkQueue(10, 0));
});
