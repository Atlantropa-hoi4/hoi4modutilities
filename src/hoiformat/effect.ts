import { andCondition, ConditionComplexExpr, ConditionFolder, extractConditionFolder, simplifyCondition } from "./condition";
import { Node, NodeValue } from "./hoiparser";
import { Scope, tryMoveScope } from "./scope";
import { nodeToString } from "./tostring";
import type { EffectTreeNode } from "../previewdef/sharedpayload";

export type EffectComplexExpr = EffectItem | EffectByCondition | RandomListEffect | null;

export interface EffectItem {
    scopeName: string;
    nodeContent: string;
    node: Node;
    scopeStack: Scope[];
}

export interface RandomListEffect {
    items: RandomListEffectItem[];
}

interface RandomListEffectItem {
    possibility: number | string;
    effect: EffectComplexExpr;
}

export interface EffectByCondition {
    control?: string;
    condition: ConditionComplexExpr;
    items: EffectComplexExpr[];
}

export interface EffectValue {
    effect: EffectComplexExpr;
}

export function extractEffectValue(nodeValue: NodeValue, scope: Scope, excludedKeys: string[] | undefined = undefined): EffectValue {
    const effect = simplifyEffect(extractEffectByCondition(nodeValue, [scope], true, [], excludedKeys));
    return {
        effect,
    };
}

/** Converts the parser-backed effect tree into the serializable shape used by graph webviews. */
export function projectEffects(effect: EffectComplexExpr): EffectTreeNode[] {
    if (effect === null) {
        return [];
    }
    if ('nodeContent' in effect) {
        return [{ kind: 'line', scopeName: effect.scopeName, content: effect.nodeContent }];
    }
    if ('condition' in effect) {
        const items = effect.items.flatMap(projectEffects);
        if (items.length === 0) {
            return [];
        }
        return effect.condition === true && !effect.control ? items : [{ kind: 'group', condition: effect.condition, ...(effect.control && { control: effect.control }), items }];
    }

    const items = effect.items
        .map(item => ({ possibility: item.possibility, effect: projectEffects(item.effect) }))
        .filter(item => item.effect.length > 0);
    return items.length === 0 ? [] : [{ kind: 'choice', items }];
}

export interface GuardedEffectItem {
    controls?: string[];
    item: EffectItem;
    condition: ConditionComplexExpr;
    possibility: number | string | undefined;
}

/** Finds named effect statements and preserves the guards and random-list weight around them. */
export function findGuardedEffectItems(
    effect: EffectComplexExpr,
    names: readonly string[],
    condition: ConditionComplexExpr = true,
    possibility: number | string | undefined = undefined,
    result: GuardedEffectItem[] = [],
    controls?: string[],
): GuardedEffectItem[] {
    if (effect === null) {
        return result;
    }
    if ('nodeContent' in effect) {
        const name = effect.node.name?.toLowerCase();
        if (name && names.includes(name)) {
            result.push({ item: effect, condition, possibility, controls });
        }
    } else if ('condition' in effect) {
        const inner = andCondition(condition, effect.condition);
        const nested = effect.control ? [...(controls ?? []), effect.control] : controls;
        effect.items.forEach(item => findGuardedEffectItems(item, names, inner, possibility, result, nested));
    } else {
        effect.items.forEach(item => findGuardedEffectItems(item.effect, names, condition, item.possibility, result, controls));
    }
    return result;
}

function extractEffectByCondition(
    nodeValue: NodeValue,
    scopeStack: Scope[],
    condition: ConditionComplexExpr = true,
    result: EffectComplexExpr[] = [],
    excludedKeys: string[] | undefined = undefined,
): EffectComplexExpr {
    if (!Array.isArray(nodeValue)) {
        return { condition: true, items: result };
    }

    const currentScope = scopeStack[scopeStack.length - 1];
    const items: EffectItem[] = [];
    let ifItem: ConditionFolder | undefined = undefined;

    const pushItemsToResult = () => {
        if (items.length > 0) {
            result.push({ condition, items: [...items] });
            items.length = 0;
        }
    };

    for (const child of nodeValue) {
        let keepIfItem = false;

        let childName = child.name?.toLowerCase().trim();

        if (excludedKeys && childName && excludedKeys.includes(childName)) {
            continue;
        }

        if (childName === 'hidden_effect') {
            pushItemsToResult();
            extractEffectByCondition(child.value, scopeStack, condition, result);
        
        } else if (childName === 'random_list') {
            if (Array.isArray(child.value)) {
                pushItemsToResult();
                const randomListItems = child.value.map(n => {
                    const weight = n.name ?? '0';
                    const numericWeight = Number(weight);
                    const possibility = weight.trim() && Number.isFinite(numericWeight) ? numericWeight : weight;
                    const effect = extractEffectByCondition(n.value, scopeStack, condition, [], ['modifier']);
                    return {
                        possibility,
                        effect,
                    };
                });
                result.push({ items: randomListItems });
            }

        } else if ((childName === 'random' || childName === 'while') && Array.isArray(child.value)) {
            pushItemsToResult();
            const limit = child.value.find(node => node.name?.toLowerCase() === 'limit');
            const chance = child.value.find(node => node.name?.toLowerCase() === 'chance');
            const control = chance && childName === 'random' ? 'random (' + nodeToString(chance) + ')' : childName;
            const guard = limit ? andCondition(condition, extractConditionFolder(limit.value, scopeStack, 'and')) : condition;
            const body = extractEffectByCondition(child.value, scopeStack, true, [], ['limit', 'chance']);
            result.push({ control, condition: guard, items: [body] });

        } else if (childName === 'if') {
            if (Array.isArray(child.value)) {
                pushItemsToResult();
                const limit = child.value.find(v => v.name === 'limit');
                if (limit) {
                    ifItem = handleIf(child, limit, scopeStack, condition, result);
                    keepIfItem = true;

                    const elseifs = child.value.filter(v => v.name === 'else_if');
                    for (const elseif of elseifs) {
                        handleElseIf(elseif, ifItem, scopeStack, result);
                        keepIfItem = false;
                    }

                    const els = child.value.find(v => v.name === 'else');
                    if (els) {
                        handleElse(els, ifItem, scopeStack, result);
                        keepIfItem = false;
                    }
                }
            }

        } else if (childName === 'else_if') {
            if (ifItem) {
                pushItemsToResult();
                handleElseIf(child, ifItem, scopeStack, result);
                keepIfItem = true;
            }

        } else if (childName === 'else') {
            if (ifItem) {
                pushItemsToResult();
                handleElse(child, ifItem, scopeStack, result);
                keepIfItem = false;
            }

        } else if (tryMoveScope(child, scopeStack, 'effect')) {
            pushItemsToResult();
            extractEffectByCondition(child.value, scopeStack, condition, result);
            scopeStack.pop();

        } else {
            items.push({
                scopeName: currentScope.scopeName,
                nodeContent: nodeToString(child),
                node: child,
                scopeStack: [...scopeStack],
            });
        }

        if (!keepIfItem) {
            ifItem = undefined;
        }
    }

    pushItemsToResult();

    return { condition: true, items: result };
}

function handleIf(ifNode: Node, limit: Node, scopeStack: Scope[], baseCondition: ConditionComplexExpr, result: EffectComplexExpr[]): ConditionFolder {
    const condition: ConditionFolder = {
        type: 'and',
        items: [
            baseCondition,
            extractConditionFolder(limit.value, scopeStack, 'and'),
        ],
    };

    extractEffectByCondition(ifNode.value, scopeStack, simplifyCondition(condition), result, ['limit', 'else_if', 'else']);
    return condition;
}

function handleElseIf(elseIfNode: Node, ifItem: ConditionFolder, scopeStack: Scope[], result: EffectComplexExpr[]) {
    if (!Array.isArray(elseIfNode.value)) {
        return;
    }
    const elseiflimit = elseIfNode.value.find(v => v.name === 'limit');
    if (elseiflimit) {
        const lastItemItems = ifItem.items;
        const newItems: ConditionComplexExpr[] = [
            ...lastItemItems.slice(0, lastItemItems.length - 1),
            {
                ...(lastItemItems[lastItemItems.length - 1] as ConditionFolder),
                type: 'andnot',
            },
            extractConditionFolder(elseiflimit.value, scopeStack, 'and'),
        ];
        ifItem.items = newItems;

        extractEffectByCondition(elseIfNode.value, scopeStack, simplifyCondition(ifItem), result, ['limit', 'else_if', 'else']);
    }
}

function handleElse(elseNode: Node, ifItem: ConditionFolder, scopeStack: Scope[], result: EffectComplexExpr[]) {
    if (Array.isArray(elseNode.value)) {
        const lastItemItems = ifItem.items;
        const newItems: ConditionComplexExpr[] = [
            ...lastItemItems.slice(0, ifItem.items.length - 1),
            {
                ...(lastItemItems[ifItem.items.length - 1] as ConditionFolder),
                type: 'andnot',
            },
        ];
        ifItem.items = newItems;
        
        extractEffectByCondition(elseNode.value, scopeStack, simplifyCondition(ifItem), result, ['limit', 'else_if', 'else']);
    }
}

function simplifyEffect(effect: EffectComplexExpr): EffectComplexExpr {
    if (effect === null) {
        return null;
    }

    if ('condition' in effect) {
        const items = effect.items.map(i => simplifyEffect(i)).filter(i => i !== null);
        if (items.length === 0) {
            return null;
        }

        if (!effect.control && effect.condition === true) {
            if (items.length === 1) {
                return simplifyEffect(items[0]);
            }
        }

        return {
            ...effect,
            items,
        };

    } else if (!('nodeContent' in effect)) {
        const items = effect.items
            .filter(item => typeof item.possibility === 'string' || item.possibility > 0)
            .map(item => ({ ...item, effect: simplifyEffect(item.effect) }));
        return items.length ? { items } : null;

    } else {
        return effect;
    }
}
