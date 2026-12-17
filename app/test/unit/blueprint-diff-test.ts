import { describe, it } from 'node:test'
import assert from 'node:assert'
import {
  operatorTitle,
  parseVariable,
  parseBlueprintText,
} from '../../src/lib/blueprint-diff/t3d-parser'
import { diffBlueprints } from '../../src/lib/blueprint-diff/graph-diff'

const EVENT_GUID = 'AAAAAAAA11111111AAAAAAAA11111111'
const PRINT_GUID = 'BBBBBBBB22222222BBBBBBBB22222222'
const EVENT_THEN = 'CCCCCCCC33333333CCCCCCCC33333333'
const PRINT_EXEC = 'DDDDDDDD44444444DDDDDDDD44444444'

function blueprintText(options: {
  readonly message: string
  readonly connected: boolean
  readonly printX: number
  readonly withBranch: boolean
}) {
  const link = options.connected ? `LinkedTo=(K2Node_CallFunction_0 ${PRINT_EXEC},),` : ''
  const backLink = options.connected ? `LinkedTo=(K2Node_Event_0 ${EVENT_THEN},),` : ''
  return `Begin Object Class=/Script/Engine.Blueprint Name="BP_Test" ExportPath="/Script/Engine.Blueprint'/Game/BP_Test.BP_Test'"
   Begin Object Class=/Script/Engine.EdGraph Name="EventGraph" ExportPath="/Script/Engine.EdGraph'/Game/BP_Test.BP_Test:EventGraph'"
      Begin Object Class=/Script/BlueprintGraph.K2Node_Event Name="K2Node_Event_0" ExportPath="/Script/BlueprintGraph.K2Node_Event'/Game/BP_Test.BP_Test:EventGraph.K2Node_Event_0'"
      End Object
      Begin Object Class=/Script/BlueprintGraph.K2Node_CallFunction Name="K2Node_CallFunction_0" ExportPath="/Script/BlueprintGraph.K2Node_CallFunction'/Game/BP_Test.BP_Test:EventGraph.K2Node_CallFunction_0'"
      End Object
${
  options.withBranch
    ? `      Begin Object Class=/Script/BlueprintGraph.K2Node_IfThenElse Name="K2Node_IfThenElse_0" ExportPath="x"
      End Object
`
    : ''
}      Begin Object Name="EventGraph" ExportPath="/Script/Engine.EdGraph'/Game/BP_Test.BP_Test:EventGraph'"
         Begin Object Name="K2Node_Event_0" ExportPath="x"
            EventReference=(MemberParent="/Script/CoreUObject.Class'/Script/Engine.Actor'",MemberName="ReceiveBeginPlay")
            NodePosX=0
            NodePosY=0
            NodeGuid=${EVENT_GUID}
            CustomProperties Pin (PinId=${EVENT_THEN},PinName="then",Direction="EGPD_Output",PinType.PinCategory="exec",PinType.PinSubCategory="",PinType.PinSubCategoryObject=None,PinType.ContainerType=None,PinType.bIsReference=False,${link}PersistentGuid=00000000000000000000000000000000,bHidden=False,)
         End Object
         Begin Object Name="K2Node_CallFunction_0" ExportPath="x"
            FunctionReference=(MemberParent="/Script/CoreUObject.Class'/Script/Engine.KismetSystemLibrary'",MemberName="PrintString")
            NodePosX=${options.printX}
            NodePosY=0
            NodeGuid=${PRINT_GUID}
            CustomProperties Pin (PinId=${PRINT_EXEC},PinName="execute",PinToolTip="Exec",Direction="EGPD_Input",PinType.PinCategory="exec",PinType.PinSubCategory="",PinType.PinSubCategoryObject=None,PinType.ContainerType=None,PinType.bIsReference=False,${backLink}bHidden=False,)
            CustomProperties Pin (PinId=EEEEEEEE55555555EEEEEEEE55555555,PinName="InString",PinFriendlyName=NSLOCTEXT("K2Node", "PrintString_InString", "In String"),Direction="EGPD_Input",PinType.PinCategory="string",PinType.PinSubCategory="",PinType.PinSubCategoryObject=None,PinType.ContainerType=None,PinType.bIsReference=False,DefaultValue="${options.message}",bHidden=False,)
         End Object
      End Object
   End Object
End Object
`
}

describe('blueprint diff', () => {
  const before = parseBlueprintText(
    blueprintText({ message: 'Hello', connected: true, printX: 300, withBranch: false })
  )

  it('reads graphs, nodes and pins', () => {
    assert.equal(before.graphs.length, 1)
    const graph = before.graphs[0]
    assert.equal(graph.name, 'EventGraph')
    assert.equal(graph.nodes.length, 2)

    const event = graph.nodes.find(n => n.className === 'K2Node_Event')
    assert.ok(event)
    assert.equal(event.title, 'Event Begin Play')
    assert.equal(event.guid, EVENT_GUID)
    assert.equal(event.pins[0].direction, 'output')
    assert.equal(event.pins[0].links[0].node, 'K2Node_CallFunction_0')

    const print = graph.nodes.find(n => n.className === 'K2Node_CallFunction')
    assert.ok(print)
    assert.equal(print.title, 'Print String')
    assert.equal(print.x, 300)
    const inString = print.pins.find(p => p.name === 'InString')
    assert.equal(inString?.defaultValue, 'Hello')
    assert.equal(inString?.friendlyName, 'In String')
  })

  it('reports no changes for identical blueprints', () => {
    const diff = diffBlueprints(before, before)
    assert.equal(diff.graphs[0].status, 'same')
    assert.ok(diff.graphs[0].edges.every(e => e.status === 'same'))
  })

  it('finds an edited default value', () => {
    const after = parseBlueprintText(
      blueprintText({ message: 'Bye', connected: true, printX: 300, withBranch: false })
    )
    const graph = diffBlueprints(before, after).graphs[0]
    const print = graph.nodes.find(n => n.node.name === 'K2Node_CallFunction_0')
    assert.equal(print?.status, 'modified')
    assert.ok(print?.changes.some(c => c.includes('"Hello" → "Bye"')))
  })

  it('finds a removed connection and an added node', () => {
    const after = parseBlueprintText(
      blueprintText({ message: 'Hello', connected: false, printX: 300, withBranch: true })
    )
    const graph = diffBlueprints(before, after).graphs[0]
    assert.equal(graph.edges.length, 1)
    assert.equal(graph.edges[0].status, 'removed')
    assert.equal(graph.counts.added, 1)
    assert.equal(graph.nodes.find(n => n.node.name === 'K2Node_Event_0')?.status, 'modified')
  })

  it('treats a position change as a move, not a modification', () => {
    const after = parseBlueprintText(
      blueprintText({ message: 'Hello', connected: true, printX: 640, withBranch: false })
    )
    const graph = diffBlueprints(before, after).graphs[0]
    assert.equal(graph.status, 'moved')
    assert.equal(graph.counts.moved, 1)
    assert.equal(graph.counts.modified, 0)
  })

  it('handles a blueprint that was added or deleted', () => {
    assert.equal(diffBlueprints(undefined, before).graphs[0].status, 'added')
    assert.equal(diffBlueprints(before, undefined).graphs[0].status, 'removed')
  })
  it('keeps only the graphs the Blueprint lists, not compiler made ones', () => {
    // Shaped like the UE 5.8 export of a compiled Blueprint
    const text = `Begin Object Class=/Script/Engine.Blueprint Name="BP_X" ExportPath="/Script/Engine.Blueprint'/Game/BP_X.BP_X'"
   Begin Object Class=/Script/Engine.EdGraph Name="EventGraph" ExportPath="/Script/Engine.EdGraph'/Game/BP_X.BP_X:EventGraph'"
      Begin Object Class=/Script/BlueprintGraph.K2Node_Composite Name="K2Node_Composite_0" ExportPath="x"
         Begin Object Class=/Script/Engine.EdGraph Name="Collapsed" ExportPath="x"
            Begin Object Class=/Script/BlueprintGraph.K2Node_Knot Name="K2Node_Knot_0" ExportPath="x"
               NodeGuid=11111111111111111111111111111111
            End Object
         End Object
         NodeGuid=22222222222222222222222222222222
      End Object
   End Object
   Begin Object Class=/Script/Engine.EdGraph Name="DoThing" ExportPath="x"
      Begin Object Class=/Script/BlueprintGraph.K2Node_FunctionEntry Name="K2Node_FunctionEntry_0" ExportPath="x"
         NodeGuid=33333333333333333333333333333333
      End Object
   End Object
   Begin Object Class=/Script/Engine.EdGraph Name="ExecuteUbergraph_BP_X" ExportPath="x"
      Begin Object Class=/Script/BlueprintGraph.K2Node_Knot Name="K2Node_Knot_9" ExportPath="x"
      End Object
   End Object
   Begin Object Class=/Script/Engine.EdGraph Name="DoThing_MERGED" ExportPath="x"
      Begin Object Class=/Script/BlueprintGraph.K2Node_Knot Name="K2Node_Knot_8" ExportPath="x"
      End Object
   End Object
   UbergraphPages(0)="/Script/Engine.EdGraph'EventGraph'"
   FunctionGraphs(0)="/Script/Engine.EdGraph'DoThing'"
End Object
`
    const names = parseBlueprintText(text).graphs.map(g => g.name)
    assert.deepEqual(names, ['EventGraph', 'Collapsed', 'DoThing'])
  })

  it('names operator nodes the way the editor draws them', () => {
    assert.equal(operatorTitle('Multiply_VectorVector'), '*')
    assert.equal(operatorTitle('LessEqual_DoubleDouble'), '<=')
    assert.equal(operatorTitle('BooleanAND'), 'AND')
    assert.equal(operatorTitle('Not_PreBool'), 'NOT')
    assert.equal(operatorTitle('BreakVector'), null)
    assert.equal(operatorTitle('Normal'), null)
  })
  it('parses and diffs variables, matching by guid', () => {
    const text = (lines: string[]) =>
      `Begin Object Class=/Script/Engine.Blueprint Name="BP_V" ExportPath="x"
${lines.map((l, i) => `   NewVariables(${i})=(${l})`).join('\n')}
End Object
`
    const grid =
      'VarName="GridManager",VarGuid=5D23FEFF48D5C77BE6DBD9B3EC2F12C3,VarType=(PinCategory="object",PinSubCategoryObject="/Script/Engine.BlueprintGeneratedClass\'/Game/X/BP_GridManager.BP_GridManager_C\'"),FriendlyName="Grid Manager",Category=INVTEXT("Target"),PropertyFlags=65541'
    const before = parseBlueprintText(
      text([
        grid,
        'VarName="Count",VarGuid=11111111111111111111111111111111,VarType=(PinCategory="int"),Category=INVTEXT("Tool"),PropertyFlags=65541,DefaultValue="1"',
        'VarName="Gone",VarGuid=22222222222222222222222222222222,VarType=(PinCategory="bool"),PropertyFlags=65541',
        'VarName="Old",VarGuid=33333333333333333333333333333333,VarType=(PinCategory="bool"),PropertyFlags=65541',
      ])
    )
    const after = parseBlueprintText(
      text([
        grid,
        'VarName="Count",VarGuid=11111111111111111111111111111111,VarType=(PinCategory="real",PinSubCategory="double"),Category=INVTEXT("Tool"),PropertyFlags=65541,DefaultValue="2"',
        'VarName="New",VarGuid=33333333333333333333333333333333,VarType=(PinCategory="bool"),PropertyFlags=65541',
        'VarName="Items",VarGuid=44444444444444444444444444444444,VarType=(PinCategory="object",PinSubCategoryObject="/Script/CoreUObject.Class\'/Script/Engine.Actor\'",ContainerType=Array),PropertyFlags=65541',
      ])
    )
    assert.equal(before.variables.length, 4)
    assert.equal(before.variables[0].typeName, 'BP_GridManager')
    assert.equal(before.variables[0].group, 'Target')
    assert.equal(before.variables[0].friendlyName, 'Grid Manager')
    assert.equal(after.variables[3].typeName, 'Array of Actor')
    assert.equal(parseVariable('nonsense'), null)

    const status = (name: string) =>
      diffBlueprints(before, after).variables.find(v => v.variable.name === name)
    assert.equal(status('GridManager')?.status, 'same')
    assert.equal(status('Count')?.status, 'modified')
    assert.deepEqual(status('Count')?.changes, [
      'Type: int → real',
      'Default: 1 → 2',
    ])
    assert.equal(status('Gone')?.status, 'removed')
    assert.equal(status('New')?.status, 'renamed')
    assert.equal(status('Items')?.status, 'added')
  })
})
