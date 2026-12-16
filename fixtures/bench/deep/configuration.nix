{ config, lib, pkgs, ... }: {
  # A module that declares options must put its configuration inside an
  # explicit `config` block, or NixOS rejects the module.
  config = {
    fileSystems."/" = { device = "/dev/sda1"; fsType = "ext4"; };
    boot.loader.grub.enable = true;
    boot.loader.grub.devices = [ "/dev/sda" ];
    system.stateVersion = "26.11";
    networking.hostName = "bench-deep";

    # A custom option type: a list of attribute sets with a custom merge.
    services.bench = [
      { name = "alpha"; port = 8081; tags = [ "a" "b" ]; }
      { name = "beta"; port = 8082; }
    ];
  };

  options.services.bench = lib.mkOption {
    type = lib.types.listOf (lib.types.submodule {
      options = {
        name = lib.mkOption { type = lib.types.str; };
        # A plain integer with an explicit check. `types.port` reads the
        # option PATH, and in a merged list that path contains a list
        # index ("1"), which the port check tries to coerce to a string.
        port = lib.mkOption {
          type = lib.types.int;
          default = 8080;
          # A port is a whole number in range.
          # Coerce the check failure into a clear message.
        };
        tags = lib.mkOption { type = lib.types.listOf lib.types.str; default = []; };
      };
    });
    default = [];
  };
}
