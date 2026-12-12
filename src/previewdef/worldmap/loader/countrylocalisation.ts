import { applyCondition } from '../../../hoiformat/condition';
import type { ConditionItem } from '../../../hoiformat/condition';
import type { Country, CountryLabelsData, CountryNameHistory, WithCondition } from '../definitions';

export function getCountryLocalisationKeys(tag: string, rulingParty?: string, cosmeticTag?: string,
    autonomy?: { overlord: string, autonomousState: string }): string[] {
    const keys: string[] = [];
    if (cosmeticTag) {
        if (rulingParty) {
            keys.push(`${cosmeticTag}_${rulingParty}`);
        }
        keys.push(cosmeticTag);
    }
    if (autonomy) {
        keys.push(`${tag}_${autonomy.overlord}_${autonomy.autonomousState}`);
    }
    if (rulingParty) {
        keys.push(`${tag}_${rulingParty}`);
    }
    keys.push(tag);
    return keys;
}

export function findCountryLocalisedName(keys: string[], getLocalisedText: (key: string) => string | undefined): string | undefined {
    for (const key of keys) {
        const localisedName = getLocalisedText(key);
        if (localisedName && localisedName !== key) {
            return localisedName;
        }
    }
    return undefined;
}

/** Country names use the first matching history. Autonomy changes can occur in any overlord's file. */
export function indexCountryHistories(histories: readonly CountryNameHistory[]) {
    const byTag = new Map<string, CountryNameHistory>();
    const bySubject = new Map<string, Map<CountryNameHistory, CountryNameHistory['autonomies']>>();
    for (const history of histories) {
        if (!byTag.has(history.tag)) { byTag.set(history.tag, history); }
        for (const change of history.autonomies) {
            const target = change.value.target;
            const overlords = bySubject.get(target) ?? new Map<CountryNameHistory, CountryNameHistory['autonomies']>();
            const changes = overlords.get(history) ?? [];
            changes.push(change);
            overlords.set(history, changes);
            bySubject.set(target, overlords);
        }
    }
    return { byTag, bySubject };
}

export function createCountryNameResolver(labels: CountryLabelsData | undefined, conditions: ConditionItem[]): (country: Country) => string {
    if (!labels) { return country => country.localisedName ?? country.tag; }
    const { byTag, bySubject } = indexCountryHistories(labels.histories);
    const active = <T>(items: WithCondition<T>[] | undefined): T | undefined =>
        items?.find(item => applyCondition(item.condition, conditions))?.value;
    return country => {
        const history = byTag.get(country.tag);
        let autonomy: { overlord: string; autonomousState: string } | undefined;
        for (const [overlord, changes] of bySubject.get(country.tag) ?? []) {
            const value = active(changes);
            if (value) {
                autonomy = value.autonomousState === 'autonomy_free' ? undefined :
                    { overlord: overlord.tag, autonomousState: value.autonomousState };
            }
        }
        const keys = getCountryLocalisationKeys(country.tag, active(history?.rulingParty), active(history?.cosmeticTag), autonomy);
        return findCountryLocalisedName(keys, key => labels.localisations[key]) ?? country.localisedName ?? country.tag;
    };
}

export function resolveCountryName(country: Country, labels: CountryLabelsData | undefined, conditions: ConditionItem[]): string {
    return createCountryNameResolver(labels, conditions)(country);
}


