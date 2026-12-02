let initialized = false;
let tooltipEl: HTMLDivElement | null = null;
let titleEl: HTMLDivElement | null = null;
let bodyEl: HTMLDivElement | null = null;
let activeTarget: HTMLElement | null = null;

function ensureTooltipDom(): HTMLDivElement {
  if (tooltipEl) return tooltipEl;
  tooltipEl = document.createElement('div');
  tooltipEl.className = 'cyber-tooltip hidden';
  tooltipEl.setAttribute('role', 'tooltip');

  titleEl = document.createElement('div');
  titleEl.className = 'cyber-tooltip__title hidden';

  bodyEl = document.createElement('div');
  bodyEl.className = 'cyber-tooltip__body';

  tooltipEl.append(titleEl, bodyEl);
  document.body.appendChild(tooltipEl);
  return tooltipEl;
}

function positionTooltip(target: HTMLElement): void {
  if (!tooltipEl || tooltipEl.classList.contains('hidden')) return;

  const rect = target.getBoundingClientRect();
  const tipRect = tooltipEl.getBoundingClientRect();
  const pad = 10;
  const gap = 8;

  let left = rect.left + rect.width * 0.5 - tipRect.width * 0.5;
  left = Math.max(pad, Math.min(window.innerWidth - tipRect.width - pad, left));

  let top = rect.top - tipRect.height - gap;
  if (top < pad) {
    top = rect.bottom + gap;
  }
  if (top + tipRect.height > window.innerHeight - pad) {
    top = Math.max(pad, window.innerHeight - tipRect.height - pad);
  }

  tooltipEl.style.left = `${Math.round(left)}px`;
  tooltipEl.style.top = `${Math.round(top)}px`;
}

function showForTarget(target: HTMLElement): void {
  const text = target.dataset.tooltip;
  if (!text) {
    hideTooltip();
    return;
  }

  const tip = ensureTooltipDom();
  activeTarget = target;

  const heading = target.dataset.tooltipTitle;
  if (titleEl) {
    if (heading) {
      titleEl.textContent = heading;
      titleEl.classList.remove('hidden');
    } else {
      titleEl.textContent = '';
      titleEl.classList.add('hidden');
    }
  }
  if (bodyEl) {
    bodyEl.textContent = text;
  }

  tip.classList.remove('hidden');
  positionTooltip(target);
}

export function hideTooltip(): void {
  activeTarget = null;
  if (tooltipEl) {
    tooltipEl.classList.add('hidden');
  }
}

export function initCyberTooltips(): void {
  if (initialized || typeof document === 'undefined') return;
  initialized = true;
  ensureTooltipDom();

  document.addEventListener('pointerover', (e) => {
    if ((e as PointerEvent).pointerType === 'touch') return;
    const target = (e.target as HTMLElement | null)?.closest<HTMLElement>(
      '[data-tooltip]'
    );
    if (target) {
      showForTarget(target);
    } else {
      hideTooltip();
    }
  });

  document.addEventListener('pointerout', (e) => {
    if (!activeTarget) return;
    const related = (e.relatedTarget as HTMLElement | null)?.closest<HTMLElement>(
      '[data-tooltip]'
    );
    if (!related) {
      hideTooltip();
    }
  });

  document.addEventListener('focusin', (e) => {
    const target = (e.target as HTMLElement | null)?.closest<HTMLElement>(
      '[data-tooltip]'
    );
    if (target) {
      showForTarget(target);
    }
  });

  document.addEventListener('focusout', () => {
    hideTooltip();
  });

  document.addEventListener('pointerdown', () => {
    hideTooltip();
  });

  window.addEventListener('blur', () => {
    hideTooltip();
  });
}
