/**
 * The interactive canvas.
 *
 * The first version drew the graph and let you click a node. That is a
 * picture of a graph, not a graph you can work with — and it is what
 * n8n and Railway do not do.
 *
 * This is the interaction layer: pan, zoom, drag, a minimap, and
 * fit-to-view. The inspiration is n8n's editor canvas and Railway's
 * service map, and the rules they share are:
 *
 *  - The canvas is a VIEWPORT, not a page. It pans and zooms under the
 *    pointer, and the world keeps its coordinates.
 *  - A node can be MOVED. Where you put it is where it stays.
 *  - There is always a way back: a minimap, and a fit button.
 *  - The interaction never fights the page. Space or a middle drag pans;
 *    the wheel zooms only when it means to.
 *
 * The positions are the LAYOUT state, which the report says must live
 * outside the evaluated project (§5.1, B-33) — so moving a node cannot
 * change the built system. The server already stores that; this reads it
 * and writes it back.
 *
 * The canvas is drawn as SVG, and the transforms are applied to a single
 * <g>, so a pan or a zoom is one attribute change rather than a redraw.
 */

export interface CanvasNode {
  id: string;
  label: string;
  sub: string;
  kind: 'host' | 'group' | 'item';
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CanvasEdge {
  from: string;
  to: string;
  kind: 'import' | 'unknown';
  /**
   * What the edge MEANS.
   *
   * An edge without a label is a line the reader has to interpret. The
   * label says the relationship in words: "imports", "provides", "needs".
   * It is optional, because a graph with hundreds of edges does not want
   * hundreds of labels.
   */
  label?: string;
}

export interface CanvasOptions {
  /** The container the canvas lives in. */
  container: HTMLElement;
  /** The nodes, in world coordinates. */
  nodes: CanvasNode[];
  /** The edges between them. */
  edges: CanvasEdge[];
  /** The node that is selected, if any. */
  selected?: string | null;
  /** Called when a node is selected. */
  onSelect?: (id: string) => void;
  /** Called when a node is moved. Called with the new position. */
  onMove?: (id: string, x: number, y: number) => void;
  /**
   * Called when a node is moved, with every moved position.
   *
   * The server wants the whole set, so this fires once at the end of a
   * drag rather than on every mouse move.
   */
  onMoveEnd?: (positions: Record<string, { x: number; y: number }>) => void;
  /** Called when the viewport changes. */
  onViewport?: (viewport: { x: number; y: number; scale: number }) => void;
  /**
   * Called when the layout is reset.
   *
   * The positions go back to the automatic layout, so the graph is
   * readable again after it has been rearranged.
   */
  onReset?: () => void;
}

const MIN_SCALE = 0.2;
const MAX_SCALE = 3;

export class CanvasView {
  #options: CanvasOptions;
  #svg: SVGSVGElement;
  #world: SVGGElement;
  #viewport = { x: 0, y: 0, scale: 1 };
  #nodes = new Map<string, CanvasNode>();
  #drag:
    | {
        kind: 'pan';
        startX: number;
        startY: number;
        originX: number;
        originY: number;
      }
    | {
        kind: 'node';
        id: string;
        offsetX: number;
        offsetY: number;
        moved: boolean;
      }
    | null = null;
  #minimap: SVGSVGElement | null = null;
  #minimapWorld: SVGGElement | null = null;

  constructor(options: CanvasOptions) {
    this.#options = options;
    this.#nodes = new Map(options.nodes.map((n) => [n.id, n]));

    this.#svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.#svg.setAttribute('class', 'canvas');
    this.#svg.setAttribute('tabindex', '0');
    this.#svg.setAttribute('role', 'application');
    this.#svg.setAttribute(
      'aria-label',
      'System composition graph. Drag to pan, scroll to zoom, drag a node to move it.',
    );

    const defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
    defs.innerHTML =
      '<marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" ' +
      'markerHeight="6" orient="auto-start-reverse">' +
      '<path d="M 0 0 L 10 5 L 0 10 z" fill="#484f58"/></marker>';
    this.#svg.appendChild(defs);

    this.#world = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    this.#world.setAttribute('class', 'canvas-world');
    this.#svg.appendChild(this.#world);

    this.#options.container.appendChild(this.#svg);
    this.#buildControls();
    this.#buildMinimap();

    this.#draw();
    this.#attach();

    // Fit once the node count is known, so the graph starts visible
    // rather than off in a corner.
    requestAnimationFrame(() => this.fit());
  }

  // -------------------------------------------------------------- drawing

  #draw(): void {
    this.#world.textContent = '';

    // The edges go first, so the nodes sit on top of them.
    const edgeLayer = document.createElementNS(
      'http://www.w3.org/2000/svg',
      'g',
    );
    edgeLayer.setAttribute('class', 'edge-layer');
    for (const edge of this.#options.edges) {
      const from = this.#nodes.get(edge.from);
      const to = this.#nodes.get(edge.to);
      if (!from || !to) continue;
      const path = document.createElementNS(
        'http://www.w3.org/2000/svg',
        'path',
      );
      path.setAttribute('class', 'edge');
      path.setAttribute('data-kind', edge.kind);
      path.setAttribute('marker-end', 'url(#arrow)');
      path.setAttribute('d', this.#edgePath(from, to));
      edgeLayer.appendChild(path);

      // The label, at the middle of the edge.
      if (edge.label) {
        const text = document.createElementNS(
          'http://www.w3.org/2000/svg',
          'text',
        );
        text.setAttribute('class', 'edge-label');
        const mid = this.#edgeMidpoint(from, to);
        text.setAttribute('x', String(mid.x));
        text.setAttribute('y', String(mid.y));
        text.textContent = edge.label;
        edgeLayer.appendChild(text);
      }
    }
    this.#world.appendChild(edgeLayer);

    for (const node of this.#options.nodes) {
      const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      g.setAttribute('class', 'node');
      g.setAttribute('data-id', node.id);
      g.setAttribute('data-kind', node.kind);
      g.setAttribute('tabindex', '0');
      g.setAttribute('role', 'button');
      g.setAttribute(
        'aria-label',
        `${node.label}, ${node.sub}. Press Enter to inspect.`,
      );
      if (this.#options.selected === node.id) {
        g.setAttribute('data-selected', 'true');
      }

      const rect = document.createElementNS(
        'http://www.w3.org/2000/svg',
        'rect',
      );
      rect.setAttribute('x', String(node.x));
      rect.setAttribute('y', String(node.y));
      rect.setAttribute('width', String(node.width));
      rect.setAttribute('height', String(node.height));
      g.appendChild(rect);

      // A coloured bar down the left of the node, so the KIND of thing
      // it is can be seen at a glance. The hue SUPPLEMENTS the label —
      // it never replaces it (report §7.2).
      const bar = document.createElementNS(
        'http://www.w3.org/2000/svg',
        'rect',
      );
      bar.setAttribute('class', 'node-kind');
      bar.setAttribute('x', String(node.x));
      bar.setAttribute('y', String(node.y));
      bar.setAttribute('width', '3');
      bar.setAttribute('height', String(node.height));
      bar.setAttribute('rx', '1.5');
      g.appendChild(bar);

      const title = document.createElementNS(
        'http://www.w3.org/2000/svg',
        'text',
      );
      title.setAttribute('x', String(node.x + 10));
      title.setAttribute('y', String(node.y + 19));
      title.textContent = node.label;
      g.appendChild(title);

      const sub = document.createElementNS(
        'http://www.w3.org/2000/svg',
        'text',
      );
      sub.setAttribute('class', 'sub');
      sub.setAttribute('x', String(node.x + 10));
      sub.setAttribute('y', String(node.y + 34));
      sub.textContent = node.sub;
      g.appendChild(sub);

      // The grab dots, on the right of the node. They are what tells
      // you the node can be dragged.
      for (let i = 0; i < 3; i += 1) {
        const dot = document.createElementNS(
          'http://www.w3.org/2000/svg',
          'rect',
        );
        dot.setAttribute('class', 'grip');
        dot.setAttribute('x', String(node.x + node.width - 14));
        dot.setAttribute('y', String(node.y + 10 + i * 6));
        dot.setAttribute('width', '2');
        dot.setAttribute('height', '2');
        dot.setAttribute('rx', '1');
        g.appendChild(dot);
      }

      this.#world.appendChild(g);
    }

    this.#applyViewport();
    this.#drawMinimap();
  }

  /** The middle of an edge, where its label goes. */
  #edgeMidpoint(from: CanvasNode, to: CanvasNode): { x: number; y: number } {
    const x1 = from.x + from.width;
    const y1 = from.y + from.height / 2;
    const x2 = to.x;
    const y2 = to.y + to.height / 2;
    return { x: (x1 + x2) / 2, y: (y1 + y2) / 2 };
  }

  /** The edge between two nodes, as a curve. */
  #edgePath(from: CanvasNode, to: CanvasNode): string {
    const x1 = from.x + from.width;
    const y1 = from.y + from.height / 2;
    const x2 = to.x;
    const y2 = to.y + to.height / 2;
    const mid = (x1 + x2) / 2;
    return `M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}`;
  }

  // ------------------------------------------------------------ viewport

  #applyViewport(): void {
    const { x, y, scale } = this.#viewport;
    this.#world.setAttribute(
      'transform',
      `translate(${x} ${y}) scale(${scale})`,
    );
    this.#options.onViewport?.(this.#viewport);
  }

  /** The bounds of every node, in world coordinates. */
  #bounds(): { x: number; y: number; width: number; height: number } {
    if (this.#options.nodes.length === 0) {
      return { x: 0, y: 0, width: 100, height: 100 };
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const n of this.#options.nodes) {
      minX = Math.min(minX, n.x);
      minY = Math.min(minY, n.y);
      maxX = Math.max(maxX, n.x + n.width);
      maxY = Math.max(maxY, n.y + n.height);
    }
    return {
      x: minX,
      y: minY,
      width: maxX - minX,
      height: maxY - minY,
    };
  }

  /** Fit the whole graph into the viewport. */
  fit(): void {
    const rect = this.#options.container.getBoundingClientRect();
    const b = this.#bounds();
    if (b.width <= 0 || b.height <= 0) return;

    const padding = 40;
    const scale = Math.min(
      (rect.width - padding * 2) / b.width,
      (rect.height - padding * 2) / b.height,
      1,
    );
    const clamped = Math.max(MIN_SCALE, Math.min(MAX_SCALE, scale));

    this.#viewport = {
      scale: clamped,
      x: (rect.width - b.width * clamped) / 2 - b.x * clamped,
      y: (rect.height - b.height * clamped) / 2 - b.y * clamped,
    };
    this.#applyViewport();
    this.#updateZoomLabel();
  }

  /** Zoom about a point in the container's coordinates. */
  #zoomAt(containerX: number, containerY: number, factor: number): void {
    const { scale } = this.#viewport;
    const next = Math.max(MIN_SCALE, Math.min(MAX_SCALE, scale * factor));
    if (next === scale) return;

    // The point under the pointer stays under the pointer.
    const worldX = (containerX - this.#viewport.x) / scale;
    const worldY = (containerY - this.#viewport.y) / scale;

    this.#viewport = {
      scale: next,
      x: containerX - worldX * next,
      y: containerY - worldY * next,
    };
    this.#applyViewport();
    this.#updateZoomLabel();
  }

  #updateZoomLabel(): void {
    const label = this.#options.container.querySelector('.zoom-label');
    if (label) {
      label.textContent = `${Math.round(this.#viewport.scale * 100)}%`;
    }
  }

  // ------------------------------------------------------------ controls

  #buildControls(): void {
    const bar = document.createElement('div');
    bar.className = 'canvas-controls';

    const mk = (
      label: string,
      title: string,
      action: () => void,
    ): HTMLButtonElement => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.title = title;
      b.setAttribute('aria-label', title);
      b.addEventListener('click', (ev) => {
        ev.stopPropagation();
        action();
      });
      return b;
    };

    bar.appendChild(
      mk('−', 'Zoom out', () => {
        const r = this.#options.container.getBoundingClientRect();
        this.#zoomAt(r.width / 2, r.height / 2, 1 / 1.2);
      }),
    );

    const label = document.createElement('span');
    label.className = 'zoom-label';
    label.textContent = '100%';
    bar.appendChild(label);

    bar.appendChild(
      mk('+', 'Zoom in', () => {
        const r = this.#options.container.getBoundingClientRect();
        this.#zoomAt(r.width / 2, r.height / 2, 1.2);
      }),
    );

    bar.appendChild(mk('⤢', 'Fit the whole graph', () => this.fit()));

    // A reset, for when the graph has been rearranged into a shape that
    // is no longer readable.
    bar.appendChild(
      mk('⟲', 'Reset the layout to the automatic one', () => {
        this.#options.onReset?.();
      }),
    );

    this.#options.container.appendChild(bar);
  }

  // ------------------------------------------------------------- minimap

  #buildMinimap(): void {
    const wrap = document.createElement('div');
    wrap.className = 'canvas-minimap';

    this.#minimap = document.createElementNS(
      'http://www.w3.org/2000/svg',
      'svg',
    );
    this.#minimap.setAttribute('class', 'minimap');
    this.#minimap.setAttribute('aria-hidden', 'true');

    this.#minimapWorld = document.createElementNS(
      'http://www.w3.org/2000/svg',
      'g',
    );
    this.#minimap.appendChild(this.#minimapWorld);

    wrap.appendChild(this.#minimap);
    this.#options.container.appendChild(wrap);

    // Clicking the minimap moves the view there.
    this.#minimap.addEventListener('pointerdown', (ev) => {
      const rect = this.#minimap?.getBoundingClientRect();
      if (!rect) return;
      const b = this.#bounds();
      const scale = this.#minimapScale(b);
      const wx = (ev.clientX - rect.left) / scale + b.x;
      const wy = (ev.clientY - rect.top) / scale + b.y;
      const c = this.#options.container.getBoundingClientRect();
      this.#viewport = {
        scale: this.#viewport.scale,
        x: c.width / 2 - wx * this.#viewport.scale,
        y: c.height / 2 - wy * this.#viewport.scale,
      };
      this.#applyViewport();
      this.#drawMinimap();
    });
  }

  #minimapScale(bounds: { width: number; height: number }): number {
    const rect = this.#minimap?.getBoundingClientRect();
    if (!rect || bounds.width <= 0) return 1;
    return Math.min(rect.width / bounds.width, rect.height / bounds.height);
  }

  #drawMinimap(): void {
    const world = this.#minimapWorld;
    if (!world) return;
    world.textContent = '';

    const b = this.#bounds();
    const scale = this.#minimapScale(b);

    for (const node of this.#options.nodes) {
      const r = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      r.setAttribute('x', String((node.x - b.x) * scale));
      r.setAttribute('y', String((node.y - b.y) * scale));
      r.setAttribute('width', String(Math.max(2, node.width * scale)));
      r.setAttribute('height', String(Math.max(1, node.height * scale)));
      r.setAttribute('class', 'minimap-node');
      r.setAttribute('data-kind', node.kind);
      world.appendChild(r);
    }

    // The rectangle showing what is currently visible.
    const rect = this.#options.container.getBoundingClientRect();
    const vx = (-this.#viewport.x / this.#viewport.scale - b.x) * scale;
    const vy = (-this.#viewport.y / this.#viewport.scale - b.y) * scale;
    const vw = (rect.width / this.#viewport.scale) * scale;
    const vh = (rect.height / this.#viewport.scale) * scale;

    const view = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    view.setAttribute('x', String(vx));
    view.setAttribute('y', String(vy));
    view.setAttribute('width', String(vw));
    view.setAttribute('height', String(vh));
    view.setAttribute('class', 'minimap-view');
    world.appendChild(view);
  }

  // ---------------------------------------------------------- interaction

  #attach(): void {
    const container = this.#options.container;

    container.addEventListener('pointerdown', (ev) => {
      const target = ev.target as Element;

      // A node: start dragging it.
      const nodeEl = target.closest('.node');
      if (nodeEl instanceof SVGElement) {
        const id = nodeEl.getAttribute('data-id');
        const node = id ? this.#nodes.get(id) : undefined;
        if (node) {
          const rect = container.getBoundingClientRect();
          const px = ev.clientX - rect.left;
          const py = ev.clientY - rect.top;
          this.#drag = {
            kind: 'node',
            id: node.id,
            offsetX: (px - this.#viewport.x) / this.#viewport.scale - node.x,
            offsetY: (py - this.#viewport.y) / this.#viewport.scale - node.y,
            moved: false,
          };
          container.setPointerCapture(ev.pointerId);
          container.classList.add('dragging-node');
          ev.preventDefault();
          return;
        }
      }

      // Anything else: pan the canvas.
      const rect = container.getBoundingClientRect();
      this.#drag = {
        kind: 'pan',
        startX: ev.clientX,
        startY: ev.clientY,
        originX: this.#viewport.x,
        originY: this.#viewport.y,
      };
      container.setPointerCapture(ev.pointerId);
      container.classList.add('dragging');
      void rect;
    });

    container.addEventListener('pointermove', (ev) => {
      const drag = this.#drag;
      if (!drag) return;
      const rect = container.getBoundingClientRect();

      if (drag.kind === 'pan') {
        this.#viewport = {
          scale: this.#viewport.scale,
          x: drag.originX + (ev.clientX - drag.startX),
          y: drag.originY + (ev.clientY - drag.startY),
        };
        this.#applyViewport();
        return;
      }

      // A node is being dragged.
      const node = this.#nodes.get(drag.id);
      if (!node) return;
      const px = ev.clientX - rect.left;
      const py = ev.clientY - rect.top;
      const nx = (px - this.#viewport.x) / this.#viewport.scale - drag.offsetX;
      const ny = (py - this.#viewport.y) / this.#viewport.scale - drag.offsetY;

      node.x = Math.round(nx);
      node.y = Math.round(ny);
      drag.moved = true;

      this.#options.onMove?.(node.id, node.x, node.y);
      this.#redrawNode(node);
      this.#redrawEdges();
      this.#drawMinimap();
    });

    const endDrag = (ev: PointerEvent): void => {
      const drag = this.#drag;
      this.#drag = null;
      container.classList.remove('dragging', 'dragging-node');
      if (container.hasPointerCapture(ev.pointerId)) {
        container.releasePointerCapture(ev.pointerId);
      }
      if (!drag) return;

      if (drag.kind === 'node' && drag.moved) {
        const node = this.#nodes.get(drag.id);
        if (node) {
          // The server wants the whole set, so every moved position is
          // sent once, at the end of the drag.
          const positions: Record<string, { x: number; y: number }> = {};
          for (const n of this.#options.nodes) {
            positions[n.id] = { x: n.x, y: n.y };
          }
          this.#options.onMoveEnd?.(positions);
        }
      }
    };

    container.addEventListener('pointerup', endDrag);
    container.addEventListener('pointercancel', endDrag);

    // The wheel zooms, about the pointer.
    container.addEventListener(
      'wheel',
      (ev) => {
        ev.preventDefault();
        const rect = container.getBoundingClientRect();
        const factor = ev.deltaY < 0 ? 1.12 : 1 / 1.12;
        this.#zoomAt(ev.clientX - rect.left, ev.clientY - rect.top, factor);
      },
      { passive: false },
    );

    // Clicking a node selects it.
    container.addEventListener('click', (ev) => {
      const nodeEl = (ev.target as Element).closest('.node');
      if (nodeEl instanceof SVGElement) {
        const id = nodeEl.getAttribute('data-id');
        if (id) this.#options.onSelect?.(id);
      }
    });

    // The keyboard: arrows move the selected node, and the zoom keys
    // work. This is what makes the canvas usable without a mouse.
    container.addEventListener('keydown', (ev) => {
      const step = ev.shiftKey ? 10 : 2;
      const nodeEl = container.querySelector('.node[data-selected="true"]');
      const id = nodeEl?.getAttribute('data-id');
      const node = id ? this.#nodes.get(id) : undefined;

      if (node) {
        let dx = 0;
        let dy = 0;
        if (ev.key === 'ArrowLeft') dx = -step;
        else if (ev.key === 'ArrowRight') dx = step;
        else if (ev.key === 'ArrowUp') dy = -step;
        else if (ev.key === 'ArrowDown') dy = step;
        if (dx !== 0 || dy !== 0) {
          ev.preventDefault();
          node.x += dx;
          node.y += dy;
          this.#redrawNode(node);
          this.#redrawEdges();
          this.#drawMinimap();
          this.#options.onMove?.(node.id, node.x, node.y);
          const positions: Record<string, { x: number; y: number }> = {};
          for (const n of this.#options.nodes) {
            positions[n.id] = { x: n.x, y: n.y };
          }
          this.#options.onMoveEnd?.(positions);
          return;
        }
      }

      if (ev.key === '0') {
        ev.preventDefault();
        this.fit();
      } else if (ev.key === '=' || ev.key === '+') {
        ev.preventDefault();
        const r = container.getBoundingClientRect();
        this.#zoomAt(r.width / 2, r.height / 2, 1.2);
      } else if (ev.key === '-') {
        ev.preventDefault();
        const r = container.getBoundingClientRect();
        this.#zoomAt(r.width / 2, r.height / 2, 1 / 1.2);
      }
    });
  }

  /** Move one node's box, in world coordinates. */
  #redrawNode(node: CanvasNode): void {
    const el = this.#options.container.querySelector(
      `.node[data-id="${CSS.escape(node.id)}"]`,
    );
    if (!(el instanceof SVGElement)) return;
    const rect = el.querySelector('rect');
    if (rect) {
      rect.setAttribute('x', String(node.x));
      rect.setAttribute('y', String(node.y));
    }
    const bar = el.querySelector('.node-kind');
    if (bar) {
      bar.setAttribute('x', String(node.x));
      bar.setAttribute('y', String(node.y));
    }
    const texts = el.querySelectorAll('text');
    texts[0]?.setAttribute('x', String(node.x + 10));
    texts[0]?.setAttribute('y', String(node.y + 19));
    texts[1]?.setAttribute('x', String(node.x + 10));
    texts[1]?.setAttribute('y', String(node.y + 34));
  }

  /** Redraw the edges, so they follow the nodes they join. */
  #redrawEdges(): void {
    const layer = this.#world.querySelector('.edge-layer');
    if (!layer) return;
    const paths = layer.querySelectorAll('path');
    let i = 0;
    for (const edge of this.#options.edges) {
      const from = this.#nodes.get(edge.from);
      const to = this.#nodes.get(edge.to);
      if (!from || !to) continue;
      paths[i]?.setAttribute('d', this.#edgePath(from, to));
      i += 1;
    }
  }

  /** Update the canvas after the selection changes. */
  setSelected(id: string | null): void {
    this.#options.selected = id;
    for (const el of this.#options.container.querySelectorAll('.node')) {
      if (el.getAttribute('data-id') === id) {
        el.setAttribute('data-selected', 'true');
      } else {
        el.removeAttribute('data-selected');
      }
    }
  }

  /** Redraw everything, after the data changed. */
  refresh(): void {
    this.#nodes = new Map(this.#options.nodes.map((n) => [n.id, n]));
    this.#draw();
  }
}
