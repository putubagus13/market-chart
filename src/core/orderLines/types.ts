/** What a line or a zone means; the renderer picks the colour. */
export type OrderLineTone = 'neutral' | 'positive' | 'negative' | 'danger';

/** A level on the price pane with a tag, which the user may be allowed to drag or close. */
export interface OrderLine {
    id: string;
    price: number;
    tone: OrderLineTone;
    /** The tag's text. */
    label: string;
    /** A second text in the tag, e.g. what reaching the level is worth. */
    value?: string;
    draggable?: boolean;
    closable?: boolean;
}

/** A shaded band between two prices, from `startTime` to the right edge. */
export interface OrderZone {
    id: string;
    from: number;
    to: number;
    startTime: number;
    tone: OrderLineTone;
}

export interface OrderLines {
    lines: readonly OrderLine[];
    zones: readonly OrderZone[];
}

export interface OrderLineMoveEvent {
    id: string;
    price: number;
}

export interface OrderLineCloseEvent {
    id: string;
}

/** What the user did to a line, as a renderer reports it. */
export type OrderLineEvent = ({ kind: 'drag' | 'drop' } & OrderLineMoveEvent) | ({ kind: 'close' } & OrderLineCloseEvent);
