import { h } from 'vue';
function svgBase(size, className, children) {
    return h('svg', {
        class: className,
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        'aria-hidden': 'true',
    }, children);
}
export function renderProviderIcon(preset, size = 16) {
    switch (preset) {
        case 'linkyrouter':
            return svgBase(size, 'lk-ai-icon lk-ai-icon--provider', [
                h('circle', { cx: 3.5, cy: 8, r: 1.5, stroke: 'currentColor', 'stroke-width': 1.4 }),
                h('circle', { cx: 12.5, cy: 4, r: 1.5, stroke: 'currentColor', 'stroke-width': 1.4 }),
                h('circle', { cx: 12.5, cy: 12, r: 1.5, stroke: 'currentColor', 'stroke-width': 1.4 }),
                h('path', {
                    d: 'M5 7.4L11 4.6M5 8.6L11 11.4',
                    stroke: 'currentColor',
                    'stroke-width': 1.4,
                    'stroke-linecap': 'round',
                }),
            ]);
        case 'openai':
            return svgBase(size, 'lk-ai-icon lk-ai-icon--provider', [
                h('path', {
                    d: 'M8 2L13 4.9V11.1L8 14L3 11.1V4.9L8 2Z',
                    stroke: 'currentColor',
                    'stroke-width': 1.4,
                    'stroke-linejoin': 'round',
                }),
                h('circle', { cx: 8, cy: 8, r: 2, stroke: 'currentColor', 'stroke-width': 1.4 }),
            ]);
        case 'anthropic':
            return svgBase(size, 'lk-ai-icon lk-ai-icon--provider', [
                h('path', {
                    d: 'M3.2 13L7.2 3H8.8L12.8 13M5.3 9.7H10.7',
                    stroke: 'currentColor',
                    'stroke-width': 1.4,
                    'stroke-linecap': 'round',
                    'stroke-linejoin': 'round',
                }),
            ]);
        case 'gemini':
            return svgBase(size, 'lk-ai-icon lk-ai-icon--provider', [
                h('path', {
                    d: 'M8 2C8.7 5.6 10.4 7.3 14 8C10.4 8.7 8.7 10.4 8 14C7.3 10.4 5.6 8.7 2 8C5.6 7.3 7.3 5.6 8 2Z',
                    stroke: 'currentColor',
                    'stroke-width': 1.35,
                    'stroke-linejoin': 'round',
                }),
            ]);
        case 'custom':
        default:
            return svgBase(size, 'lk-ai-icon lk-ai-icon--provider', [
                h('path', {
                    d: 'M5.5 4.5L2.5 8L5.5 11.5M10.5 4.5L13.5 8L10.5 11.5M9 3.5L7 12.5',
                    stroke: 'currentColor',
                    'stroke-width': 1.4,
                    'stroke-linecap': 'round',
                    'stroke-linejoin': 'round',
                }),
            ]);
    }
}
export function renderCheckIcon(size = 14) {
    return svgBase(size, 'lk-ai-icon', [
        h('path', {
            d: 'M3.2 8.2L6.4 11.4L12.8 4.8',
            stroke: 'currentColor',
            'stroke-width': 1.6,
            'stroke-linecap': 'round',
            'stroke-linejoin': 'round',
        }),
    ]);
}
export function renderAlertIcon(size = 14) {
    return svgBase(size, 'lk-ai-icon', [
        h('path', {
            d: 'M8 2.4L13.8 12.8H2.2L8 2.4Z',
            stroke: 'currentColor',
            'stroke-width': 1.35,
            'stroke-linejoin': 'round',
        }),
        h('path', {
            d: 'M8 6.2V9.1M8 11.1V11.2',
            stroke: 'currentColor',
            'stroke-width': 1.5,
            'stroke-linecap': 'round',
        }),
    ]);
}
export function renderPlugIcon(size = 14) {
    return svgBase(size, 'lk-ai-icon', [
        h('path', {
            d: 'M6 2.5V5.5M10 2.5V5.5M4 5.5H12V8.2C12 10.1 10.4 11.5 8.5 11.5H7.5C5.6 11.5 4 10.1 4 8.2V5.5ZM8 11.5V13.8',
            stroke: 'currentColor',
            'stroke-width': 1.35,
            'stroke-linecap': 'round',
            'stroke-linejoin': 'round',
        }),
    ]);
}
export function renderExternalLinkIcon(size = 13) {
    return svgBase(size, 'lk-ai-icon', [
        h('path', {
            d: 'M9.5 2.5H13.5V6.5M13.3 2.7L7.5 8.5M12 9.5V12.2C12 12.9 11.4 13.5 10.7 13.5H3.8C3.1 13.5 2.5 12.9 2.5 12.2V5.3C2.5 4.6 3.1 4 3.8 4H6.5',
            stroke: 'currentColor',
            'stroke-width': 1.35,
            'stroke-linecap': 'round',
            'stroke-linejoin': 'round',
        }),
    ]);
}
export function renderSearchIcon(size = 14) {
    return svgBase(size, 'lk-ai-icon', [
        h('circle', { cx: 7.2, cy: 7.2, r: 4.3, stroke: 'currentColor', 'stroke-width': 1.4 }),
        h('path', {
            d: 'M10.4 10.4L13.5 13.5',
            stroke: 'currentColor',
            'stroke-width': 1.4,
            'stroke-linecap': 'round',
        }),
    ]);
}
export function renderTrashIcon(size = 14) {
    return svgBase(size, 'lk-ai-icon', [
        h('path', {
            d: 'M2.8 4.4H13.2M6 4.4V3C6 2.6 6.3 2.3 6.7 2.3H9.3C9.7 2.3 10 2.6 10 3V4.4M4.2 4.4L4.8 12.6C4.9 13.2 5.4 13.7 6 13.7H10C10.6 13.7 11.1 13.2 11.2 12.6L11.8 4.4',
            stroke: 'currentColor',
            'stroke-width': 1.35,
            'stroke-linecap': 'round',
            'stroke-linejoin': 'round',
        }),
    ]);
}
export function renderPlusIcon(size = 14) {
    return svgBase(size, 'lk-ai-icon', [
        h('path', {
            d: 'M8 3V13M3 8H13',
            stroke: 'currentColor',
            'stroke-width': 1.5,
            'stroke-linecap': 'round',
        }),
    ]);
}
export function renderChevronRightIcon(size = 14, className = 'lk-ai-icon') {
    return svgBase(size, className, [
        h('path', {
            d: 'M6 4L10 8L6 12',
            stroke: 'currentColor',
            'stroke-width': 1.5,
            'stroke-linecap': 'round',
            'stroke-linejoin': 'round',
        }),
    ]);
}
export function renderChevronDownIcon(size = 14) {
    return svgBase(size, 'lk-ai-icon', [
        h('path', {
            d: 'M4 6L8 10L12 6',
            stroke: 'currentColor',
            'stroke-width': 1.5,
            'stroke-linecap': 'round',
            'stroke-linejoin': 'round',
        }),
    ]);
}
