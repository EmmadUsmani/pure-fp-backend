import { defineModule } from "@pure-fp-backend/framework/module"
import { dbPaymentProvider } from "./db.ts"
import { memoryPaymentProvider } from "./memory.ts"

export const paymentsModule = defineModule({
  name: "payments",
  handlers: {
    // Nobody authorizes a payment in a process running on its own, so the fake approves what it was never told about.
    memory: () => memoryPaymentProvider({ approveUnknown: true }).handlers,
    db: ({ database }) => dbPaymentProvider(database),
  },
})
