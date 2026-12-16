{
  description = "NixCanvas fleet fixture — three machines with roles and tags";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.11";
  };

  outputs = { self, nixpkgs }:
    let
      system = "x86_64-linux";

      # A shared base. The fleet's roles and tags are declared by each
      # machine's own configuration, so no fleet tool is needed.
      base = { config, pkgs, ... }: {
        fileSystems."/" = {
          device = "/dev/disk/by-label/nixos";
          fsType = "ext4";
        };
        boot.loader.grub.enable = true;
        boot.loader.grub.devices = [ "/dev/sda" ];
        system.stateVersion = "26.11";

        # The fleet metadata is declared through a REAL, declared option,
        # because an option that is not declared does not appear in the
        # evaluated configuration at all. `environment.etc` is a freeform
        # string option, so it can carry the metadata as text.
        environment.etc."nixcanvas-fleet".text = ''
          name = "web-01"
          roles = frontend public
          tags = production http
        '';
      };
    in
    {
      nixosConfigurations.web = nixpkgs.lib.nixosSystem {
        inherit system;
        modules = [
          base
          ({ config, ... }: {
            environment.etc."nixcanvas-fleet".text = ''
              name = "web-01"
              roles = frontend public
              tags = production http
            '';
          })
        ];
      };

      nixosConfigurations.db = nixpkgs.lib.nixosSystem {
        inherit system;
        modules = [
          base
          ({ config, ... }: {
            environment.etc."nixcanvas-fleet".text = ''
              name = "db-01"
              roles = database
              tags = production private
            '';
          })
        ];
      };

      nixosConfigurations.build = nixpkgs.lib.nixosSystem {
        inherit system;
        modules = [
          base
          ({ config, ... }: {
            environment.etc."nixcanvas-fleet".text = ''
              name = "build-01"
              roles = builder
              tags = ephemeral
            '';
          })
        ];
      };
    };
}
