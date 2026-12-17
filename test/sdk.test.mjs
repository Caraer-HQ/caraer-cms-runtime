import test from 'node:test'
import assert from 'node:assert/strict'
import {compile,usesModuleSdk} from '../build/module-sdk/compiler.mjs'
const sdk='import {Card,RecordLink} from "@caraer/module-sdk";'
test('static module produces only supported layout data',()=>{
 const d=compile(sdk+'export default <Card><RecordLink mode="sidebar" /></Card>')
 assert.equal(d.runtime,2)
 assert.equal(d.layout.children[0].props.mode,"sidebar")
})
test('custom dependencies isolate the entire module',()=>{
 const source=sdk+'import * as THREE from "three"; export default <Card/>'
 assert.equal(compile(source).mode,"iframe")
 assert.throws(()=>compile(source,"native"))
 assert.equal(compile(sdk+'export default <Card/>',"iframe").mode,"iframe")
})
test('syntax, executable expressions and navigation restrictions',()=>{
 assert.throws(()=>compile(sdk+'export default <Card>'))
 assert.throws(()=>compile(sdk+'export default <RecordLink mode="raw"/>'))
 assert.equal(compile(sdk+'export default <Card>{window.location}</Card>').mode,'iframe')
})

test('source imports choose SDK processing regardless of renderer or settings filename',()=>{
 assert.equal(usesModuleSdk(sdk+'export default <Card/>'),true);
 assert.equal(usesModuleSdk(sdk+'import * as T from "three";export default <Card/>'),true);
 assert.equal(usesModuleSdk('// '+sdk),false);
 assert.equal(usesModuleSdk('import type {Context} from "@caraer/module-sdk";'),false);
})
