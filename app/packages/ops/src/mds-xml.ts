// Reads MDS model package XML; shared by the model and the rule converter.
import { XMLParser } from 'fast-xml-parser';

const REPEATING = new Set(['Model', 'Entity', 'EntityMemberType', 'MetadataAttribute', 'AttributeGroup', 'EntityMembers', 'Member', 'Attribute',
  'BusinessRule', 'DerivedHierarchy', 'DerivedHierarchyLevel', 'ExplicitHierarchy', 'ExportView', 'Version', 'BRAction', 'BRCondition', 'BRConditionTreeNode', 'anyType']);
// trimValues off: member codes must reach the code check exactly as MDS stored them.
export const parser = new XMLParser({ removeNSPrefix: true, ignoreAttributes: false, parseTagValue: false, trimValues: false, isArray: (n) => REPEATING.has(n) });

// The parsed DataContract XML is untyped; every read goes through list/text/int.
export type X = any;
export const list = (v: X): X[] => (Array.isArray(v) ? v : []);
export const text = (v: X): string => (typeof v === 'string' ? v : typeof v?.['#text'] === 'string' ? v['#text'] : '');
export const int = (v: X): number | null => (/^\d+$/.test(text(v).trim()) ? Number(text(v)) : null);
export const MIDNIGHT = /^(\d{4}-\d{2}-\d{2})T00:00:00(?:\.0*)?$/;
