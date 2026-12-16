# Setting up Fabric MDM for a new client

From an empty Fabric workspace to a working app with a model, roles and a retention policy. Follow it top to bottom; every step links to the detail. It assumes you deploy from a clone of this repository on Windows with PowerShell.

## 1. Prerequisites

- **A Fabric capacity** for the client, larger than F2 ([why](deploy.md#before-the-first-deploy)), and one workspace per environment (dev, test, prod) on it.
- **An owner account** per environment, ideally a service account (`svc-mdm-prod@client.com`), with a Fabric licence and the Admin role on the workspace. It becomes the app's identity ([operations.md](operations.md#identity)).
- **The first administrator**: a named person's Entra email.
- **A workstation** with Node.js 22.13 or later, PowerShell 7, git and this repository. In `app/`: `npm install`, and create `packages/functions/host.json` as shown in [deploy.md](deploy.md#before-the-first-deploy).
- **The Rayfin CLI signed in** as the owner account: `npx rayfin login`, then `npx rayfin login status`.

## 2. Deploy the app

From `app/`, follow [deploy.md → Deploy an environment](deploy.md#deploy-an-environment) steps 1 to 6:

```powershell
npm run fabric:setup -- --workspace-id <workspace GUID>                            # SQL database and Lakehouse
npx rayfin up --workspace-id <workspace GUID> --item-name fabric-mdm --dry-run
npx rayfin up --workspace-id <workspace GUID> --item-name fabric-mdm
'<MDM_SQL_SERVER from setup>'   | npx rayfin secret set MDM_SQL_SERVER --stdin
'<MDM_SQL_DATABASE from setup>' | npx rayfin secret set MDM_SQL_DATABASE --stdin
'first.admin@client.com'        | npx rayfin secret set MDM_BOOTSTRAP_ADMIN --stdin
npx rayfin up --workspace-id <workspace GUID> --item-name fabric-mdm                # picks up the secrets
```

Open the app URL that `rayfin up` printed and sign in as the first administrator. The first call migrates the database and makes that person an administrator. Then add the Lakehouse shortcut:

```powershell
npm run fabric:setup -- --workspace-id <workspace GUID> --shortcut
```

## 3. Rebrand (optional)

Everything client-specific is in three files under `app/packages/frontend/src/`:
- `brand.ts`: the app name;
- `brand-mark.svg`: the logo;
- `global.css`: the accent colour (`#11706a`, used by `--color-brand`, `--color-brand-foreground`, `--color-primary` and `--color-ring`). Keep a contrast of at least 4.5:1 against white.

Deploy again (`rayfin up`) afterwards.

## 4. Load the configuration

The configuration (models, entities, attributes, field rules, duplicate rules, business rules, hierarchies and, optionally, reference members) moves as a JSON package. Roles, owners and ordinary members are not part of it.

**A new client** can start from the sample "Customers" model in [`samples/customer-model.json`](../samples/customer-model.json): a `Country` reference entity with five countries, and a `Customer` entity with approval switched on, a sensitive credit limit, a field rule and a duplicate rule. Edit a copy to fit the client, or build the model in the app and skip this step.

**Promoting from another environment** (dev → test → prod): export there and import here.

```powershell
npm run ops -- config export --out mdm-config.json --with-reference-data --deployment <dev workspace>
```

Import. The first command is a dry run that prints the plan; nothing changes until `--apply`:

```powershell
npm run ops -- config import --file ../samples/customer-model.json --with-reference-data
npm run ops -- config import --file ../samples/customer-model.json --with-reference-data --apply
```

- The import only adds and updates; it never deletes or retypes anything. Running it again plans nothing.
- **Conflicts** (for example an attribute with the same code but another data type) are listed and block `--apply`. Fix them in the package or the target, or add `--allow-conflicts` to apply everything else.
- **Notes** list things in the target that the package doesn't have; they are kept.
- The import needs a global administrator. `--deployment <name>` picks another entry from `rayfin/.deployments.json`.

## 5. Grant roles

In the app, open **Security**. Pick the whole model or an entity and add people with a role: administrator, steward, requestor, approver or read-only, optionally limited to a scope value (for the sample: a country). Model and entity owners can then administer their own area. Every change goes to the security log.

Share the app item with every user (Execute). **Give end users no workspace role**: the workspace exposes all data in OneLake ([why](deploy.md#data-visibility-in-onelake)).

## 6. Set a retention policy

Agree with the client how long to keep old versions, closed change requests and the security log, then:

```powershell
npm run ops -- retention set history 730
npm run ops -- retention set changeRequests 730
npm run ops -- retention set securityLog 2555
npm run ops -- retention run            # dry run
```

Schedule `retention run --apply` as described in [operations.md](operations.md#retention-b-18). Without a policy, everything is kept.

For prod, also raise the database's point-in-time restore window to 35 days ([operations.md](operations.md#backup-and-restore-b-27)).

## 7. Verify

On dev or test (never prod: it leaves a test model behind):

```powershell
npm run test:fabric
```

It should be all green ([what it checks](deploy.md#verify-a-deployment)). Then check by hand, as the first administrator:

- [ ] The model appears; a member can be created, edited and its history shows the change.
- [ ] On the `Customer` entity, saving a change creates a change request; another user with the approver role can approve it, and approving your own is refused with a readable message.
- [ ] A requestor sees the credit limit hidden; an approver can read it.
- [ ] **Publish** on an entity creates release 1, and within a few minutes `mdm_pub.<model>_<entity>` appears in the Lakehouse `mdm_publication`.
- [ ] `npm run ops -- retention show` lists your policies.
- [ ] `npx rayfin telemetry query "traces | where severityLevel >= 3 | take 5" --timespan PT1H` shows no unexpected errors.

## Next

- Day-to-day running, backups and monitoring: [operations.md](operations.md).
- Outside systems: [api.md](api.md).
