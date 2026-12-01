/**
 * Tests for concurrency control utilities
 */
import { beforeEach, describe, expect, it } from 'vitest';

import { AsyncLock, LOCK_KEYS, OperationQueue } from '../concurrency';

describe('Concurrency Control', () => {
  describe('AsyncLock', () => {
    let lock: AsyncLock;

    beforeEach(() => {
      lock = new AsyncLock();
    });

    it('should prevent concurrent access to same resource', async () => {
      const results: number[] = [];

      const task = async (id: number) => {
        const release = await lock.acquire('resource');
        try {
          results.push(id);
          await new Promise((resolve) => setTimeout(resolve, 10));
          results.push(id);
        } finally {
          release();
        }
      };

      await Promise.all([task(1), task(2), task(3)]);

      // Results should be paired (1,1,2,2,3,3 or similar)
      // Not interleaved like (1,2,1,3,2,3)
      expect(results).toHaveLength(6);
      for (let i = 0; i < results.length; i += 2) {
        expect(results[i]).toBe(results[i + 1]);
      }
    });

    it('should allow concurrent access to different resources', async () => {
      const release1 = await lock.acquire('resource1');
      const release2 = await lock.acquire('resource2');

      expect(lock.isLocked('resource1')).toBe(true);
      expect(lock.isLocked('resource2')).toBe(true);

      release1();
      release2();
    });

    it('should timeout if lock is held too long', async () => {
      const release = await lock.acquire('test', 100);

      // Don't release, try to acquire with short timeout
      await expect(lock.acquire('test', 50)).rejects.toThrow('Lock timeout');

      release();
    });

    it('should execute function with lock protection', async () => {
      let counter = 0;

      const increment = async () => {
        return await lock.withLock('counter', async () => {
          const current = counter;
          await new Promise((resolve) => setTimeout(resolve, 10));
          counter = current + 1;
          return counter;
        });
      };

      const results = await Promise.all([increment(), increment(), increment()]);

      expect(counter).toBe(3);
      expect(results).toEqual([1, 2, 3]);
    });

    it('should release lock even if function throws', async () => {
      await expect(
        lock.withLock('test', async () => {
          throw new Error('Test error');
        }),
      ).rejects.toThrow('Test error');

      // Lock should be released
      expect(lock.isLocked('test')).toBe(false);
    });

    it('tryAcquire should return null if lock is held', async () => {
      const release = await lock.acquire('test');

      const tryRelease = lock.tryAcquire('test');
      expect(tryRelease).toBeNull();

      release();

      const tryRelease2 = lock.tryAcquire('test');
      expect(tryRelease2).not.toBeNull();
      tryRelease2!();
    });

    it('should clear all locks', async () => {
      await lock.acquire('test1');
      await lock.acquire('test2');

      expect(lock.isLocked('test1')).toBe(true);
      expect(lock.isLocked('test2')).toBe(true);

      lock.clearAll();

      expect(lock.isLocked('test1')).toBe(false);
      expect(lock.isLocked('test2')).toBe(false);
    });
  });

  describe('OperationQueue', () => {
    let queue: OperationQueue;

    beforeEach(() => {
      queue = new OperationQueue();
    });

    it('should execute operations in order', async () => {
      const results: number[] = [];

      const promises = [
        queue.enqueue(async () => {
          await new Promise((resolve) => setTimeout(resolve, 30));
          results.push(1);
        }),
        queue.enqueue(async () => {
          await new Promise((resolve) => setTimeout(resolve, 10));
          results.push(2);
        }),
        queue.enqueue(async () => {
          results.push(3);
        }),
      ];

      await Promise.all(promises);

      expect(results).toEqual([1, 2, 3]);
    });

    it('should return operation results', async () => {
      const result1 = queue.enqueue(async () => 'first');
      const result2 = queue.enqueue(async () => 'second');

      expect(await result1).toBe('first');
      expect(await result2).toBe('second');
    });

    it('should handle operation errors', async () => {
      const result1 = queue.enqueue(async () => 'success');
      const result2 = queue.enqueue(async () => {
        throw new Error('Test error');
      });
      const result3 = queue.enqueue(async () => 'after error');

      expect(await result1).toBe('success');
      await expect(result2).rejects.toThrow('Test error');
      expect(await result3).toBe('after error');
    });
  });

  describe('LOCK_KEYS', () => {

    it('should have unique lock keys', () => {
      const keys = Object.values(LOCK_KEYS);
      const uniqueKeys = new Set(keys);
      expect(uniqueKeys.size).toBe(keys.length);
    });
  });
});
