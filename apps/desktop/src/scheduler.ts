import type { Schedule } from './settings.js';

/** Dia local no formato AAAA-MM-DD. */
export function localDay(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Já passou da hora escolhida e ainda não rodou hoje? */
export function isDue(now: Date, schedule: Schedule, lastRunDay: string | null): boolean {
  return schedule.enabled && now.getHours() >= schedule.hour && lastRunDay !== localDay(now);
}

export type IdleState = 'active' | 'idle' | 'locked' | 'unknown';

/**
 * Roda na primeira inatividade depois da hora escolhida (sistema ocioso, mas desbloqueado: você está
 * por perto para fazer o login) ou logo ao desbloquear a sessão.
 */
export function shouldRunNow(input: {
  now: Date;
  schedule: Schedule;
  lastRunDay: string | null;
  idleState: IdleState;
  unlocked?: boolean;
}): boolean {
  if (!isDue(input.now, input.schedule, input.lastRunDay)) return false;
  return input.unlocked === true || input.idleState === 'idle';
}

export interface SchedulerDeps {
  now: () => Date;
  schedule: () => Schedule;
  lastRunDay: () => string | null;
  idleState: () => IdleState;
  /** Chamado quando é hora; quem chama grava `lastRunDay` ao começar. */
  run: () => void;
  intervalMs?: number;
}

export class Scheduler {
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly deps: SchedulerDeps) {}

  start(): void {
    this.stop();
    this.timer = setInterval(() => this.tick(), this.deps.intervalMs ?? 60_000);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Confere agora; `unlocked` quando a sessão acabou de ser desbloqueada. */
  tick(unlocked = false): boolean {
    const due = shouldRunNow({
      now: this.deps.now(),
      schedule: this.deps.schedule(),
      lastRunDay: this.deps.lastRunDay(),
      idleState: unlocked ? 'active' : this.deps.idleState(),
      unlocked,
    });
    if (due) this.deps.run();
    return due;
  }
}
