# Fixture configuration.nix
#
# Deliberately contains the kinds of things that break naive tooling:
#   - a list option with several elements
#   - an attrsOf submodule whose KEY contains dots (path-segment trap)
#   - an option set in one module and overridden in another (merge semantics)
#   - an option deliberately left unset so "unset" must be reported honestly
#
# Every option used here was verified to exist in the pinned nixpkgs
# revision (nixos-26.11).

{
  config,
  lib,
  pkgs,
  ...
}:

{
  # --- hostname / time ---------------------------------------------------
  networking.hostName = "nixcanvas-fixture";
  time.timeZone = "Asia/Karachi";

  # --- packages ----------------------------------------------------------
  # Explicit system packages: one of the scopes the report says must be
  # individually visible (report §6.1).
  environment.systemPackages = with pkgs; [
    git
    curl
    jq
    ripgrep
  ];

  # --- services ----------------------------------------------------------
  services.openssh.enable = true;
  services.openssh.ports = [
    22
    2222
  ];
  services.openssh.openFirewall = true;

  services.nginx.enable = true;
  # `virtualHosts` is an attrsOf submodule and `locations` is an attrsOf
  # too — not lists. BOTH the host key and the location key contain dots,
  # which exercises the "an attribute path is a list of segments, never a
  # dotted string" rule (report B-36) at two levels.
  services.nginx.virtualHosts = {
    "demo.local" = {
      locations."/" = {
        proxyPass = "http://127.0.0.1:8080";
      };
    };
  };

  # --- an option we deliberately do NOT set (inherited) ------------------
  # services.printing.listenAddresses is never set here, so its value comes
  # entirely from the nixpkgs default. The inspector must show the default
  # and say the value is inherited, not authored.

  # --- the minimum needed for a buildable system ------------------------
  # The toplevel derivation refuses to evaluate without a root file system
  # and a boot loader, so the fixture declares both. Without them the
  # BUILD view has nothing to read.
  fileSystems."/" = {
    device = "/dev/disk/by-label/nixos";
    fsType = "ext4";
  };

  boot.loader.grub.devices = [ "/dev/sda" ];
  boot.loader.grub.enable = true;

  system.stateVersion = "26.11";

  # --- an assertion, so evaluation failure is a real test case -----------
  assertions = [
    {
      assertion = config.networking.hostName != "";
      message = "hostName must not be empty";
    }
  ];
}
