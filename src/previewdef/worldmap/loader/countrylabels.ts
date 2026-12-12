import { uniqBy } from 'lodash';
import { listFilesFromModOrHOI4, readFileFromModOrHOI4 } from '../../../util/fileloader';
import { createLocalisedTextQuickIfReadyResolver } from '../../../util/localisationIndex';
import { mapWithConcurrency } from '../../../util/common';
import { error } from '../../../util/debug';
import type { LoaderSession } from '../../../util/loader/loader';
import type { ConditionItem } from '../../../hoiformat/condition';
import type { Bookmark, Country, CountryLabelsData } from '../definitions';
import type { LoadResult } from './common';
import { parseCountryNameHistory } from './countryhistory';
import { getCountryLocalisationKeys, indexCountryHistories } from './countrylocalisation';
import { loadMapFont } from './mapfont';

export async function loadCountryLabelsData(countries: Country[], bookmarks: Bookmark[], session: LoaderSession): Promise<LoadResult<CountryLabelsData>> {
    const files = (await listFilesFromModOrHOI4('history/countries', { recursively: true }))
        .filter(file => file.toLowerCase().endsWith('.txt'));
    session.throwIfCancelled();
    const rows = await mapWithConcurrency(files, 4, async file => {
        session.throwIfCancelled();
        const tag = file.replace(/\\/g, '/').split('/').pop()?.match(/^([A-Za-z0-9_]+)/)?.[1];
        if (!tag) { return undefined; }
        try {
            const [content] = await readFileFromModOrHOI4('history/countries/' + file);
            session.throwIfCancelled();
            const conditions: ConditionItem[] = [];
            return { history: parseCountryNameHistory(content.toString(), tag, bookmarks, conditions), conditions };
        } catch (e) {
            session.throwIfCancelled();
            error(e);
            return undefined;
        }
    });
    session.throwIfCancelled();
    // Both display conditions and duplicate tag precedence follow file order, even for slow reads.
    const histories = rows.flatMap(row => row ? [row.history] : []);
    const conditionExprs = rows.flatMap(row => row?.conditions ?? []);
    const { byTag, bySubject } = indexCountryHistories(histories);
    const keys = new Set<string>();
    for (const country of countries) {
        const history = byTag.get(country.tag);
        const parties = new Set([undefined, ...(history?.rulingParty.map(item => item.value) ?? [])]);
        const cosmetics = new Set([undefined, ...(history?.cosmeticTag.map(item => item.value) ?? [])]);
        for (const party of parties) {
            for (const cosmetic of cosmetics) {
                getCountryLocalisationKeys(country.tag, party, cosmetic).forEach(key => keys.add(key));
            }
        }
        for (const [overlord, changes] of bySubject.get(country.tag) ?? []) {
            for (const change of changes) {
                keys.add(`${country.tag}_${overlord.tag}_${change.value.autonomousState}`);
            }
        }
    }
    const localisations: Record<string, string> = Object.create(null);
    const resolveText = createLocalisedTextQuickIfReadyResolver();
    for (const key of keys) {
        const value = resolveText(key);
        if (value && value !== key) { localisations[key] = value; }
    }
    const font = await loadMapFont([...Object.values(localisations), ...countries.map(country => country.localisedName ?? country.tag)], session);
    session.throwIfCancelled();
    return {
        result: { histories, localisations, mapFont: font.result,
            conditionExprs: uniqBy(conditionExprs, item => `${item.scopeName}\0${item.nodeContent}`) },
        dependencies: ['history/countries/*', 'history/countries/**/*', ...font.dependencies],
        warnings: font.warnings,
    };
}
