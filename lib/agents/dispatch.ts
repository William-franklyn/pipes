import { after } from "next/server";

// Push, not pull: when a task becomes ready, Pipes starts its hosted agents itself.
// The job runs after the response is sent, so callers never wait for the model.
type Scheduler = (job: () => Promise<void>) => void;
let scheduler: Scheduler | null = null;

export function setScheduler(s: Scheduler | null) {
  scheduler = s; // tests use this to await the job
}

export function dispatch(kind?: string) {
  const job = async () => {
    try {
      const { runHosted } = await import("./runner");
      await runHosted(kind);
    } catch (e) {
      console.error("[pipes] hosted dispatch failed:", e instanceof Error ? e.message : e);
    }
  };
  if (scheduler) return scheduler(job);
  try {
    after(job);
  } catch {
    void job(); // outside a request (scripts): just run it
  }
}
