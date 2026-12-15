# Northwind MDS packages

Four SQL Server Master Data Services model deployment packages (`.pkg`, XML), used as the reference model for the MDS migration (E13a, 2.0).

Source: [zinykov/NorthwindBI](https://github.com/zinykov/NorthwindBI/tree/65c5d1a4447bd82ecd3463f0c97ca68bf2d652f9/MDS), commit `65c5d1a`, by Denis Zinukov, under the MIT licence in [LICENSE](LICENSE). Unchanged.

| Package | Entities | Members | Business rules | Derived hierarchies |
|---|---|---|---|---|
| ProductNW.pkg | Category, Product | 87 | 2 | 1 |
| CustomerNW.pkg | Customer | 92 | 1 | 0 |
| EmployeeNW.pkg | Employee | 10 | 2 | 0 |
| Holidays.pkg | DateType, Holidays | 349 | 3 | 0 |
