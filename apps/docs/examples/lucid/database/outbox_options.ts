export const outboxOptions = {
  extraTaskColumns: [
    { name: 'account_id', sqlType: 'uuid references accounts (id) on delete set null' },
    { name: 'priority', sqlType: 'integer', nullable: false, defaultSql: '0' },
  ],
} as const
