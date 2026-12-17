/**
 * The command bar.
 *
 * nix-inspect's best idea: a path navigator that live-updates as you
 * type, with tab completion. You type `networking.hostName` and see its
 * value, its type, and the files that declare it — without hunting
 * through twelve thousand options.
 *
 * The path is a SEGMENT array, never a dotted string, because a segment
 * may contain a dot (report B-36). So `demo.local` is ONE segment, and
 * the bar quotes it: `"demo.local".x`.
 *
 * The bar debounces: the evaluator is not cheap, and nobody wants a
 * request per keystroke.
 */

import { api } from './api.ts';

export interface CommandOutcome {
  path: string[];
  description: string;
  type: string;
  value: string;
  defaultValue?: string;
  declarations: string[];
  definedBy: string[];
}

/** How long to wait after a keystroke before looking anything up. */
const DEBOUNCE_MS = 220;

export class CommandBar {
  #input: HTMLInputElement;
  #result: HTMLElement;
  #completions: HTMLElement;
  #timer: number | null = null;
  /** The segment currently being completed, and the completions for it. */
  #completionsFor: string[] = [];
  #completionIndex = 0;
  /** The path the last successful lookup was for. */
  #lastPath: string[] = [];
  /** The number of the newest lookup. Only the newest may write. */
  #requestTicket = 0;

  constructor(
    input: HTMLInputElement,
    result: HTMLElement,
    completions: HTMLElement,
  ) {
    this.#input = input;
    this.#result = result;
    this.#completions = completions;

    this.#input.addEventListener('input', () => this.#onInput());
    this.#input.addEventListener('keydown', (ev) => this.#onKeyDown(ev));
    this.#input.addEventListener('blur', () => {
      // The completions close on blur, but a little later, so a click on
      // one of them still lands.
      window.setTimeout(() => this.#hideCompletions(), 160);
    });
  }

  /** The path currently typed, as segments. */
  get path(): string[] {
    return parsePath(this.#input.value);
  }

  #onInput(): void {
    if (this.#timer !== null) window.clearTimeout(this.#timer);
    this.#timer = window.setTimeout(() => {
      void this.#update();
    }, DEBOUNCE_MS);
  }

  async #update(): Promise<void> {
    const segments = this.path;

    // Every lookup carries a number, and only the newest one may write
    // to the bar. Two lookups can be in flight at once — the first is
    // slow, the second is fast — and without this the SLOWER one would
    // land last and overwrite the answer to the question actually being
    // asked. That is how the bar ends up showing yesterday's value.
    const ticket = ++this.#requestTicket;
    const stale = (): boolean => ticket !== this.#requestTicket;

    if (segments.length === 0) {
      this.#clearResult();
      await this.#loadCompletions(segments);
      return;
    }

    // The completions come first: they are cheap, and they are what the
    // user wants while typing.
    await this.#loadCompletions(segments, stale);
    if (stale()) return;

    // The lookup must never throw into the void: a failure here would
    // leave the bar blank with no explanation, which is the one thing a
    // truth-telling tool must not do.
    try {
      const response = await api.command(segments);
      if (stale()) return;
      this.#show(response.outcome, segments);
    } catch (err) {
      if (stale()) return;
      this.#result.dataset.kind = 'error';
      this.#result.innerHTML =
        '<span class="cmd-label">error</span> ' +
        escapeHtml(err instanceof Error ? err.message : String(err));
    }
  }

  async #loadCompletions(
    segments: string[],
    stale: () => boolean = () => false,
  ): Promise<void> {
    if (segments.length === 0) {
      this.#hideCompletions();
      return;
    }
    let response: Awaited<ReturnType<typeof api.complete>>;
    try {
      response = await api.complete(segments);
    } catch {
      this.#hideCompletions();
      return;
    }
    if (stale()) return;
    if (response.outcome.kind !== 'known') {
      this.#hideCompletions();
      return;
    }
    this.#completionsFor = response.outcome.value.completions;
    this.#completionIndex = 0;
    this.#showCompletions(segments);
  }

  #showCompletions(segments: string[]): void {
    if (this.#completionsFor.length === 0) {
      this.#hideCompletions();
      return;
    }
    this.#completions.textContent = '';
    for (const completion of this.#completionsFor.slice(0, 12)) {
      const li = document.createElement('li');
      li.setAttribute('role', 'option');
      li.textContent = completion;
      li.addEventListener('mousedown', (ev) => {
        ev.preventDefault();
        this.#useCompletion(completion);
      });
      this.#completions.appendChild(li);
    }
    this.#completions.hidden = false;
  }

  #hideCompletions(): void {
    this.#completions.hidden = true;
    this.#completions.textContent = '';
  }

  /** Put a completion into the input, replacing the segment being typed. */
  #useCompletion(completion: string): void {
    const segments = this.path;
    const parent = segments.slice(0, -1);
    const next = [...parent, completion];
    this.#input.value = formatPath(next);
    this.#input.focus();
    void this.#update();
  }

  #onKeyDown(ev: KeyboardEvent): void {
    // Tab completes the segment being typed.
    if (ev.key === 'Tab' && this.#completionsFor.length > 0) {
      ev.preventDefault();
      const completion =
        this.#completionsFor[
          this.#completionIndex % this.#completionsFor.length
        ];
      if (completion) this.#useCompletion(completion);
      return;
    }

    // The arrows move through the completions.
    if (
      (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') &&
      this.#completionsFor.length > 0
    ) {
      ev.preventDefault();
      this.#completionIndex += ev.key === 'ArrowDown' ? 1 : -1;
      if (this.#completionIndex < 0) {
        this.#completionIndex = this.#completionsFor.length - 1;
      }
      this.#completionIndex %= this.#completionsFor.length;
      const items = this.#completions.querySelectorAll('li');
      items.forEach((item, i) => {
        item.classList.toggle('is-active', i === this.#completionIndex);
      });
      return;
    }

    // Enter looks the path up.
    if (ev.key === 'Enter') {
      ev.preventDefault();
      if (this.#timer !== null) window.clearTimeout(this.#timer);
      void this.#update();
    }
  }

  #clearResult(): void {
    this.#result.textContent = '';
    this.#result.dataset.kind = '';
    this.#lastPath = [];
  }

  #show(
    outcome:
      | { kind: 'known'; value: CommandOutcome }
      | { kind: 'unknown'; reason: string }
      | { kind: 'error'; message: string },
    segments: string[],
  ): void {
    this.#result.textContent = '';

    if (outcome.kind === 'unknown') {
      this.#result.dataset.kind = 'unknown';
      this.#result.innerHTML = `<span class="cmd-label">unknown</span> ${escapeHtml(outcome.reason)}`;
      this.#lastPath = [];
      return;
    }

    if (outcome.kind === 'error') {
      this.#result.dataset.kind = 'error';
      this.#result.innerHTML = `<span class="cmd-label">error</span> ${escapeHtml(outcome.message)}`;
      this.#lastPath = [];
      return;
    }

    const value = outcome.value;
    this.#result.dataset.kind = 'known';
    this.#lastPath = value.path;

    const parts: string[] = [];

    if (value.description) {
      parts.push(
        `<span class="cmd-desc">${escapeHtml(value.description)}</span>`,
      );
    }

    parts.push(
      `<span class="cmd-type">${escapeHtml(shortType(value.type))}</span>`,
    );

    parts.push(`<span class="cmd-value">${escapeHtml(value.value)}</span>`);

    if (
      value.defaultValue !== undefined &&
      value.defaultValue !== value.value
    ) {
      parts.push(
        `<span class="cmd-default">default ${escapeHtml(value.defaultValue)}</span>`,
      );
    }

    if (value.declarations.length > 0) {
      const files = value.declarations
        .map((d) => d.split('/').pop() ?? d)
        .slice(0, 3)
        .join(', ');
      const more =
        value.declarations.length > 3
          ? ` (+${value.declarations.length - 3} more)`
          : '';
      parts.push(
        `<span class="cmd-from" title="${escapeHtml(
          value.declarations.join('\\n'),
        )}">declared in ${escapeHtml(files)}${more}</span>`,
      );
    }

    this.#result.innerHTML = parts.join(' ');

    // The path that was looked up, so the user can see what was actually
    // asked for.
    const shown = formatPath(value.path);
    if (shown !== formatPath(segments)) {
      this.#result.insertAdjacentHTML(
        'afterbegin',
        `<span class="cmd-actual">${escapeHtml(shown)}</span> `,
      );
    }
  }
}

/**
 * Parse a typed path into SEGMENTS.
 *
 * A dot separates segments unless it is inside a quoted segment.
 */
export function parsePath(input: string): string[] {
  const text = input.trim();
  if (text === '') return [];

  const segments: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let started = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] as string;

    if (quote) {
      if (ch === quote) {
        quote = null;
        continue;
      }
      current += ch;
      started = true;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      started = true;
      continue;
    }
    if (ch === '.') {
      if (!started) return [];
      segments.push(current);
      current = '';
      started = false;
      continue;
    }
    current += ch;
    started = true;
  }

  if (!started && current === '') return segments;
  segments.push(current);
  return segments;
}

/** Render a path back to the form the bar accepts. */
export function formatPath(segments: string[]): string {
  return segments
    .map((s) => (/^[A-Za-z_][A-Za-z0-9_'-]*$/.test(s) ? s : JSON.stringify(s)))
    .join('.');
}

/** The type, without the constraint prose. */
function shortType(type: string): string {
  const t = type.trim();
  const matching = t.indexOf(' matching the pattern');
  if (matching !== -1) return t.slice(0, matching);
  const semicolon = t.indexOf(';');
  if (semicolon !== -1) return t.slice(0, semicolon);
  return t.length > 60 ? `${t.slice(0, 60)}…` : t;
}

/** Escape text for the HTML. */
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
