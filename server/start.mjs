import { createServer } from 'node:http'
import { access } from './access.mjs'

createServer({ requestTimeout: 30000 }, access(process.env)).listen(Number(process.env.PORT || 3000), process.env.HOST || '127.0.0.1')
