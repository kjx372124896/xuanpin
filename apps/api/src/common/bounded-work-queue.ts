import { ServiceUnavailableException } from "@nestjs/common";

export class BoundedWorkQueue {
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(private readonly maxQueued = 10, private readonly concurrency = 1) {
    if (!Number.isInteger(maxQueued) || maxQueued < 0 || !Number.isInteger(concurrency) || concurrency < 1) {
      throw new Error("任务队列容量必须是非负整数，并发数必须是正整数。");
    }
  }

  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.active >= this.concurrency) {
      if (this.waiters.length >= this.maxQueued) throw new ServiceUnavailableException("导入解析任务较多，请稍后重试。");
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    } else this.active += 1;
    try {
      return await work();
    } finally {
      const next = this.waiters.shift();
      if (next) next();
      else this.active -= 1;
    }
  }
}
