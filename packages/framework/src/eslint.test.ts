import { RuleTester } from "eslint"
import tseslint from "typescript-eslint"
import { describe, it } from "vitest"
import { defineInPureFilesRule } from "./eslint.ts"

RuleTester.describe = describe
RuleTester.it = it

const ruleTester = new RuleTester({ languageOptions: { parser: tseslint.parser } })

const workflow = `defineWorkflow({ name: "a" }, function* () {})`
const request = `defineRequest("a")`
const curried = `defineRequest<{ readonly n: number }, never, string>()("a")`
const member = `framework.defineWorkflow({ name: "a" }, function* () {})`
const renamed = `import { defineWorkflow as workflow } from "@pure-fp-backend/framework"\nworkflow({ name: "a" }, function* () {})`

const invalid = (code: string, name: string) => ({
  code,
  filename: "x.ts",
  errors: [{ message: `${name} may only be called in a .pure.ts file, so the purity rules apply to it.` }],
})

ruleTester.run("define-in-pure-files", defineInPureFilesRule, {
  valid: [
    { code: workflow, filename: "x.pure.ts" },
    { code: curried, filename: "x.pure.ts" },
    { code: workflow, filename: "x.test.ts" },
    { code: curried, filename: "x.fixtures.ts" },
    { code: `call(workflow)`, filename: "x.ts" },
    { code: renamed, filename: "x.pure.ts" },
  ],
  invalid: [
    invalid(workflow, "defineWorkflow"),
    invalid(request, "defineRequest"),
    invalid(curried, "defineRequest"),
    invalid(member, "defineWorkflow"),
    invalid(renamed, "defineWorkflow"),
  ],
})
