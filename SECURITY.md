# Security

Thank you for helping keep Wrkbench and the workshops that use it safe.

## Reporting a problem

**Please do not report security problems in a public issue.**

Report them privately through GitHub instead:

1. Go to the repository's [**Security** tab](https://github.com/hussxin5046/filament-tracker/security).
2. Press **Report a vulnerability**.
3. Describe the problem, how to reproduce it, and what someone could do with it.

Only the maintainers can see the report. You will get a reply as soon as possible, and you will be kept informed while it is fixed. Once a fix is released, you will be credited unless you would rather not be.

## What counts

Anything that lets someone do or see what they should not, for example:

- reading or changing another workspace's data, or acting above your role;
- getting into an account without its password;
- abusing the public job request or progress pages;
- printer control carrying out anything for Wrkbench other than a pause or a light switch, or for someone who is not an operator or above in the paired workspace;
- the printer bridge sending a printer anything other than a status request or a request for its camera's pictures, sending pictures without `--camera`, or connecting to a printer outside a private network;
- the printer control program (`printer-mcp/`) starting, resuming, cancelling or heating without a person confirming it, or giving a printer's access code to another device.

## Supported versions

Wrkbench does not have numbered releases yet. Fixes go into the `main` branch, so please check that a problem still happens there before reporting it.

If you run your own copy, keep it up to date with `main`, set your own long random `JWT_SECRET`, and serve it over HTTPS. See [Self-hosting](docs/wiki/Self-hosting.md).
