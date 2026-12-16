# Fixture: a second module, imported separately.
#
# Its purpose is to give the module import graph multiple nodes, and to
# override a value set in configuration.nix so the inspector has a real
# merge/override case to report (report §4.1).

{
  config,
  lib,
  pkgs,
  ...
}:

{
  # Adds one more explicit system package.
  environment.systemPackages = [ pkgs.cowsay ];

  # A distinct real option, so "which module contributed this?" is
  # non-trivial and the answer is not "the only module that could".
  services.printing.enable = true;

  # Deliberately leaves services.printing.paperDefault unset so the
  # inspector must report a partially-defined submodule honestly.
}
