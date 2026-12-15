// A minimal package: entities with attributes and leaf members, in the shape MDS writes.
type Attr = { name: string; type?: string; dataType?: string; info?: number; domain?: string };
type Mem = { code: string; name?: string; values?: Record<string, string | { code: string }> };
export function pkg(model: string, entities: { name: string; attrs?: Attr[]; members?: Mem[] }[], hierarchies = ''): string {
  const attr = (a: Attr) => `<a:MetadataAttribute><a:Identifier><a:Name>${a.name}</a:Name><a:MemberType>Leaf</a:MemberType></a:Identifier>`
    + `<a:AttributeType>${a.type ?? (a.domain ? 'Domain' : 'FreeForm')}</a:AttributeType><a:DataType>${a.dataType ?? 'Text'}</a:DataType>`
    + `<a:DataTypeInformation>${a.info ?? 50}</a:DataTypeInformation><a:DisplayWidth>100</a:DisplayWidth>`
    + `${a.domain ? `<a:DomainEntityId><a:Name>${a.domain}</a:Name></a:DomainEntityId>` : '<a:DomainEntityId/>'}<a:SortOrder>20</a:SortOrder></a:MetadataAttribute>`;
  const sys = '<a:MetadataAttribute><a:Identifier><a:Name>Name</a:Name><a:MemberType>Leaf</a:MemberType></a:Identifier><a:AttributeType>FreeForm</a:AttributeType>'
    + '<a:DataType>Text</a:DataType><a:DataTypeInformation>250</a:DataTypeInformation><a:IsName>true</a:IsName><a:IsSystem>true</a:IsSystem></a:MetadataAttribute>'
    + '<a:MetadataAttribute><a:Identifier><a:Name>Code</a:Name><a:MemberType>Leaf</a:MemberType></a:Identifier><a:AttributeType>FreeForm</a:AttributeType>'
    + '<a:DataType>Text</a:DataType><a:DataTypeInformation>250</a:DataTypeInformation><a:IsCode>true</a:IsCode><a:IsSystem>true</a:IsSystem></a:MetadataAttribute>';
  const value = (v: string | { code: string }) => typeof v === 'string'
    ? `<a:Value i:type="b:string" xmlns:b="http://www.w3.org/2001/XMLSchema">${v}</a:Value>`
    : `<a:Value i:type="a:MemberIdentifier"><a:Code>${v.code}</a:Code><a:MemberType>Leaf</a:MemberType></a:Value>`;
  const member = (m: Mem) => `<a:Member><a:MemberId><a:Name>${m.name ?? m.code}</a:Name><a:Code>${m.code}</a:Code><a:MemberType>Leaf</a:MemberType></a:MemberId>`
    + `<a:Attributes>${Object.entries(m.values ?? {}).map(([k, v]) => `<a:Attribute><a:Identifier><a:Name>${k}</a:Name></a:Identifier>${value(v)}</a:Attribute>`).join('')}</a:Attributes></a:Member>`;
  return '<Package xmlns="http://schemas.datacontract.org/2004/07/Microsoft.MasterDataServices.Deployment" xmlns:i="http://www.w3.org/2001/XMLSchema-instance">'
    + '<metadata xmlns:a="http://schemas.microsoft.com/sqlserver/masterdataservices/2009/09"><a:Models><a:Model>'
    + `<a:Identifier><a:Name>${model}</a:Name></a:Identifier><a:Entities>`
    + entities.map((e) => `<a:Entity><a:Identifier><a:Name>${e.name}</a:Name></a:Identifier><a:MemberTypes><a:EntityMemberType><a:Attributes>`
      + sys + (e.attrs ?? []).map(attr).join('') + '</a:Attributes><a:Type>Leaf</a:Type></a:EntityMemberType></a:MemberTypes></a:Entity>').join('')
    + `</a:Entities>${hierarchies ? `<a:DerivedHierarchies>${hierarchies}</a:DerivedHierarchies>` : ''}</a:Model></a:Models></metadata><masterData xmlns:a="http://schemas.microsoft.com/sqlserver/masterdataservices/2009/09">`
    + entities.map((e) => `<a:EntityMembers><a:EntityId><a:Name>${e.name}</a:Name></a:EntityId><a:MemberType>Leaf</a:MemberType>`
      + `<a:Members>${(e.members ?? []).map(member).join('')}</a:Members></a:EntityMembers>`).join('')
    + '</masterData></Package>';
}


/** A DerivedHierarchyLevel; `foreign` is the entity holding `attr` (the level below). */
export type Level = { entity: string; type?: string; foreign?: string; attr?: string; recursive?: boolean; visible?: boolean };
/** A DerivedHierarchy; `levels` top first, so the index is MDS's LevelNumber (higher = lower in the tree). */
export function dh(name: string, levels: Level[], anchorNullRecursions = true): string {
  const id = (n?: string) => (n ? `<a:Name>${n}</a:Name>` : '');
  return `<a:DerivedHierarchy><a:Identifier><a:Name>${name}</a:Name></a:Identifier><a:AnchorNullRecursions>${anchorNullRecursions}</a:AnchorNullRecursions>`
    + `<a:IsRecursive>${levels.some((l) => l.recursive)}</a:IsRecursive><a:Levels>`
    + levels.map((l, i) => `<a:DerivedHierarchyLevel><a:Identifier><a:Name>${l.entity}</a:Name></a:Identifier><a:DisplayName>${l.entity}</a:DisplayName>`
      + `<a:EntityId>${id(l.entity)}</a:EntityId><a:ForeignEntityId>${id(l.foreign)}</a:ForeignEntityId><a:ForeignId>${id(l.attr ?? l.entity)}</a:ForeignId>`
      + `<a:ForeignType>${l.type ?? (l.attr ? 'DBA' : 'Entity')}</a:ForeignType><a:IsRecursive>${!!l.recursive}</a:IsRecursive><a:IsVisible>${l.visible ?? true}</a:IsVisible>`
      + `<a:LevelNumber>${i}</a:LevelNumber><a:ManyToManyChildAttributeId/><a:MemberType>Leaf</a:MemberType></a:DerivedHierarchyLevel>`).join('')
    + '</a:Levels></a:DerivedHierarchy>';
}
