import * as assert from 'assert';
import { parseHoi4File } from '../../src/hoiformat/hoiparser';
import { extractEventIds, getEvents } from '../../src/previewdef/event/schema';
import { readFixture } from '../testUtils';

describe('event schema fixtures', () => {
    it('indexes only declared top-level event IDs in the same namespace and type order as previews', () => {
        const source = `
            add_namespace = second
            add_namespace = first
            @event_id = first.1
            news_event = { id = second.2 option = { country_event = { id = first.9 } } }
            country_event = { id = @event_id }
            state_event = { id = "first.3" }
            unit_leader_event = { id = first.4 }
            operative_leader_event = { id = second.5 }
            country_event = { id = second.1 }
            country_event = { id = undeclared.7 }
            country_event = { title = no_id }
        `;
        const ids = extractEventIds(parseHoi4File(source, '', { keepTokens: false }));
        assert.deepStrictEqual(ids, ['second.1', 'second.2', 'second.5', 'first.1', 'first.3', 'first.4']);
        const preview = getEvents(parseHoi4File(source), 'events/sample.txt');
        assert.deepStrictEqual(ids, Object.values(preview.eventItemsByNamespace).flat().map(event => event.id));
    });

    it('extracts namespaces and child events from modern event files', () => {
        const events = getEvents(parseHoi4File(readFixture('events', 'modern-events.txt')), 'events/modern-events.txt');
        const modernEvents = events.eventItemsByNamespace.modern;

        assert.ok(modernEvents);
        assert.strictEqual(modernEvents.length, 4);

        const firstEvent = modernEvents.find(event => event.id === 'modern.1');
        const newsEvent = modernEvents.find(event => event.id === 'modern.2');
        const operativeEvent = modernEvents.find(event => event.id === 'modern.3');

        assert.ok(firstEvent);
        assert.ok(newsEvent);
        assert.ok(operativeEvent);
        assert.deepStrictEqual(firstEvent?.immediate.childEvents, [
            {
                scopeName: '{event_target}',
                eventName: 'modern.2',
                days: 0,
                hours: 0,
                randomDays: 0,
                randomHours: 0,
                condition: true,
                possibility: undefined,
            },
        ]);
        assert.deepStrictEqual(firstEvent?.options[0]?.childEvents, [
            {
                scopeName: '{event_target}',
                eventName: 'modern.3',
                days: 0,
                hours: 6,
                randomDays: 0,
                randomHours: 2,
                condition: true,
                possibility: undefined,
            },
        ]);
        assert.strictEqual(newsEvent?.type, 'news');
        assert.deepStrictEqual(operativeEvent?.immediate.childEvents, [
            {
                scopeName: 'test_vendor',
                eventName: 'modern.4',
                days: 2,
                hours: 0,
                randomDays: 1,
                randomHours: 0,
                condition: true,
                possibility: undefined,
            },
        ]);
    });

});
